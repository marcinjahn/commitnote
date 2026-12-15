import { MAIN_BRANCH, REPO_CONFIG_PATH } from "../../format/v1";
import {
  fromBase64,
  toBase64,
  utf8Decode,
  utf8Encode,
} from "../../crypto/base64";
import type { ForgeRepoLocation } from "../repo-coordinates";
import { parseLinkHeader } from "../link-header";
import {
  createRateLimitRecorder,
  byPath,
  decodeBase64Text,
  defaultFetch,
  parseCommittedAt,
} from "../forge-http";
import { API_BASE, gitHubErrorFor, sendGitHubRequest } from "./github-api";
import { StorageError, isStorageError, withMainUnchanged } from "../errors";
import type {
  CommitFileChange,
  CommitRequest,
  CommitResult,
  CommitSummary,
  ContentCreatingOperation,
  FileAtCommit,
  FindOldestCommitRequest,
  StorageAdapter,
  StorageAdapterOptions,
  StorageWriteLimits,
  ListCommitsRequest,
  ReplaceHistoryRequest,
  RepoInspection,
  RootEntry,
  TreeEntry,
} from "../storage-adapter";
import { isShareImageFileName, shareContentFiles } from "../share-files";
import type { ShareContent, ShareHost, ShareLocator } from "../share-host";
import type { AdapterCapabilities } from "../provider-capabilities";
import { GITHUB_CAPABILITIES, GITHUB_DATA_DELETION } from "./github-capabilities";

export interface GitHubAdapterOptions extends StorageAdapterOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export function createGitHubAdapter(
  coordinates: ForgeRepoLocation,
  options: GitHubAdapterOptions,
): StorageAdapter {
  return new GitHubAdapter(coordinates, options);
}

// Within GitHub's secondary limits for content-creating requests (80 per
// minute, 500 per hour).
export const GITHUB_WRITE_LIMITS: StorageWriteLimits = {
  perMinute: 60,
  perHour: 400,
};

// GitHub documents no size limit for POST /git/trees, but very large
// requests time out; bigger change sets are split into chained tree requests
// that still end in one commit.
export const MAX_TREE_REQUEST_BYTES = 1_000_000;
export const MAX_TREE_REQUEST_ENTRIES = 500;

type GitHubTreeEntryBody = {
  readonly path: string;
  readonly mode: "100644";
  readonly type: "blob";
} & ({ readonly sha: string | null } | { readonly content: string });

const GIT_SHA_HEX_LENGTH = 40;

function treeEntryFor(
  change: CommitFileChange,
  createdBlobShas: ReadonlyMap<string, string>,
): GitHubTreeEntryBody {
  const base = { path: change.path, mode: "100644", type: "blob" } as const;
  switch (change.kind) {
    case "delete":
      return { ...base, sha: null };
    case "upsert-blob":
      return { ...base, sha: change.blobSha };
    case "upsert-text":
      return { ...base, content: change.text };
    case "upsert-bytes":
      return {
        ...base,
        sha:
          createdBlobShas.get(change.path) ?? "0".repeat(GIT_SHA_HEX_LENGTH),
      };
  }
}

function chunkTreeEntries(
  entries: readonly GitHubTreeEntryBody[],
): GitHubTreeEntryBody[][] {
  const chunks: GitHubTreeEntryBody[][] = [];
  let current: GitHubTreeEntryBody[] = [];
  let currentBytes = 0;
  for (const entry of entries) {
    const bytes = utf8Encode(JSON.stringify(entry)).byteLength;
    if (
      current.length > 0 &&
      (current.length >= MAX_TREE_REQUEST_ENTRIES ||
        currentBytes + bytes > MAX_TREE_REQUEST_BYTES)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(entry);
    currentBytes += bytes;
  }
  if (current.length > 0 || chunks.length === 0) {
    chunks.push(current);
  }
  return chunks;
}

export function gitHubTreeRequestCount(
  changes: readonly CommitFileChange[],
): number {
  const entries = changes.map((change) => treeEntryFor(change, new Map()));
  return chunkTreeEntries(entries).length;
}

export function gitHubCommitCost(changes: readonly CommitFileChange[]): number {
  const blobCount = changes.filter(
    (change) => change.kind === "upsert-bytes",
  ).length;
  return gitHubTreeRequestCount(changes) + 2 + blobCount;
}

const MAX_COMMITS_PER_PAGE = 100;

interface GitHubCommitListItem {
  readonly sha: string;
  readonly parents: readonly { readonly sha: string }[];
  readonly commit: {
    readonly message: string;
    readonly committer: { readonly date: string } | null;
  };
}

interface GitHubContentsBody {
  readonly type?: string;
  readonly sha?: string;
  readonly encoding?: string;
  readonly content?: string;
}

function contentsPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function decodeBase64Content(content: string): Uint8Array {
  return fromBase64(content.replace(/\s+/g, ""));
}

function gistFiles(
  files: Record<string, string>,
): Record<string, { content: string }> {
  return Object.fromEntries(
    Object.entries(files).map(([name, content]) => [name, { content }]),
  );
}

class GitHubAdapter implements StorageAdapter {
  readonly limits = GITHUB_WRITE_LIMITS;
  readonly shareHost: ShareHost = {
    create: (content) => this.createShare(content),
    update: (locator, content) => this.updateShare(locator, content),
    delete: (locator) => this.deleteShare(locator),
  };
  readonly capabilities: AdapterCapabilities = {
    atomicCommits: { kind: "native" },
    historyRemoval: {
      supported: true,
      replaceHistory: (request) => this.replaceHistory(request),
    },
    blobPreUpload: {
      supported: true,
      createBlob: (bytes) => this.createBlob(bytes),
    },
    observedRateLimit: {
      supported: true,
      current: () => this.rateLimit.current(),
    },
    sharing: GITHUB_CAPABILITIES.sharing,
    repositoryLink: GITHUB_CAPABILITIES.repositoryLink,
    dataDeletion: GITHUB_DATA_DELETION,
  };
  private readonly ownerPath: string;
  private readonly repoPath: string;
  private readonly accessToken: string;
  private readonly onContentCreatingRequest:
    ((request: { operation: ContentCreatingOperation }) => void) | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly blobCache = new Map<string, string>();
  private headMemo: { etag: string; head: string } | null = null;
  private readonly rateLimit = createRateLimitRecorder({
    remaining: "x-ratelimit-remaining",
    reset: "x-ratelimit-reset",
  });

  constructor(coordinates: ForgeRepoLocation, options: GitHubAdapterOptions) {
    this.ownerPath = encodeURIComponent(coordinates.owner);
    this.repoPath = encodeURIComponent(coordinates.repo);
    this.accessToken = options.accessToken;
    this.onContentCreatingRequest = options.onContentCreatingRequest;
    this.fetchImpl = options.fetch ?? defaultFetch;
    this.now = options.now ?? Date.now;
  }

  commitCost(changes: readonly CommitFileChange[]): number {
    return gitHubCommitCost(changes);
  }

  private report(operation: ContentCreatingOperation): void {
    this.onContentCreatingRequest?.({ operation });
  }

  private send(
    path: string,
    init: {
      method: string;
      body?: unknown;
      headers?: Readonly<Record<string, string>>;
    },
  ): Promise<Response> {
    return sendGitHubRequest(
      this.fetchImpl,
      this.accessToken,
      path.startsWith("https://")
        ? path
        : `/repos/${this.ownerPath}/${this.repoPath}${path}`,
      init,
      (response) => this.rateLimit.record(response),
    );
  }

  private errorFor(response: Response): Promise<StorageError> {
    return gitHubErrorFor(response, this.now);
  }

  private async createShare(content: ShareContent): Promise<ShareLocator> {
    this.report("createShare");
    const response = await this.send(`${API_BASE}/gists`, {
      method: "POST",
      body: {
        public: false,
        description: "Encrypted commitnote share",
        files: gistFiles(shareContentFiles(content)),
      },
    });
    if (!response.ok) {
      const error = await this.errorFor(response);
      // Without the gist permission GitHub answers 403 or 404.
      throw isStorageError(error, "NotFound")
        ? new StorageError("Forbidden", { status: error.status })
        : error;
    }
    const body = (await response.json().catch(() => null)) as {
      id?: unknown;
    } | null;
    const gistId = body?.id;
    if (typeof gistId !== "string" || gistId === "") {
      throw new StorageError("Server", { status: response.status });
    }
    return { provider: "github", gistId };
  }

  private async updateShare(
    locator: ShareLocator,
    content: ShareContent,
  ): Promise<void> {
    if (locator.provider !== "github") {
      throw new StorageError("Server");
    }
    this.report("updateShare");
    const url = `${API_BASE}/gists/${encodeURIComponent(locator.gistId)}`;
    const current = await this.send(url, { method: "GET" });
    if (!current.ok) throw await this.errorFor(current);
    const currentBody = (await current.json().catch(() => null)) as {
      files?: unknown;
    } | null;
    const currentNames =
      typeof currentBody?.files === "object" && currentBody.files !== null
        ? Object.keys(currentBody.files)
        : [];

    const next = shareContentFiles(content);
    const files: Record<string, { content: string } | null> = gistFiles(next);
    for (const name of currentNames) {
      if (isShareImageFileName(name) && !(name in next)) files[name] = null;
    }
    const response = await this.send(url, { method: "PATCH", body: { files } });
    if (!response.ok) throw await this.errorFor(response);
  }

  private async deleteShare(locator: ShareLocator): Promise<void> {
    if (locator.provider !== "github") {
      throw new StorageError("Server");
    }
    this.report("deleteShare");
    const response = await this.send(
      `${API_BASE}/gists/${encodeURIComponent(locator.gistId)}`,
      { method: "DELETE" },
    );
    if (response.status === 404) return;
    if (!response.ok) throw await this.errorFor(response);
  }

  async inspect(): Promise<RepoInspection> {
    const repoResponse = await this.send("", { method: "GET" });
    if (!repoResponse.ok) {
      throw await this.errorFor(repoResponse);
    }
    const repoBody = (await repoResponse.json()) as {
      permissions?: { push?: boolean };
    };
    const canWrite = repoBody.permissions?.push === true;

    const refResponse = await this.send(`/git/ref/heads/${MAIN_BRANCH}`, {
      method: "GET",
    });
    if (refResponse.status === 409) {
      return { kind: "empty", canWrite };
    }
    if (refResponse.status === 404) {
      return { kind: "populated", canWrite, main: null };
    }
    if (!refResponse.ok) {
      throw await this.errorFor(refResponse);
    }
    const refBody = (await refResponse.json()) as { object: { sha: string } };
    const head = refBody.object.sha;

    const configResponse = await this.send(
      `/contents/${REPO_CONFIG_PATH}?ref=${head}`,
      { method: "GET" },
    );
    if (configResponse.status === 404) {
      return {
        kind: "populated",
        canWrite,
        main: {
          head,
          repoConfigText: null,
          rootEntries: await this.listRootEntries(head),
        },
      };
    }
    if (!configResponse.ok) {
      throw await this.errorFor(configResponse);
    }
    const configBody = (await configResponse.json()) as { content: string };
    const repoConfigText = utf8Decode(decodeBase64Content(configBody.content));
    return {
      kind: "populated",
      canWrite,
      main: { head, repoConfigText, rootEntries: null },
    };
  }

  private async listRootEntries(commitSha: string): Promise<RootEntry[]> {
    const response = await this.send(`/git/trees/${commitSha}`, {
      method: "GET",
    });
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    const body = (await response.json()) as {
      tree: readonly { path: string; type: string }[];
    };
    return body.tree.map((entry) => ({
      name: entry.path,
      // Submodules ("commit") are listed as directories.
      type: entry.type === "blob" ? "blob" : "tree",
    }));
  }

  async initialize(configText: string, message: string): Promise<CommitResult> {
    this.report("initialize");
    const putResponse = await this.send(`/contents/${REPO_CONFIG_PATH}`, {
      method: "PUT",
      body: {
        message,
        content: toBase64(utf8Encode(configText)),
      },
    });
    if (putResponse.status === 409 || putResponse.status === 422) {
      return { kind: "stale" };
    }
    if (!putResponse.ok) {
      throw await this.errorFor(putResponse);
    }
    const putBody = (await putResponse.json()) as { commit: { sha: string } };
    const sha = putBody.commit.sha;

    const refResponse = await this.send(`/git/ref/heads/${MAIN_BRANCH}`, {
      method: "GET",
    });
    if (refResponse.status === 404) {
      this.report("createRef");
      const createRefResponse = await this.send("/git/refs", {
        method: "POST",
        body: { ref: `refs/heads/${MAIN_BRANCH}`, sha },
      });
      if (createRefResponse.status === 422) {
        return { kind: "stale" };
      }
      if (!createRefResponse.ok) {
        throw await this.errorFor(createRefResponse);
      }
      return { kind: "ok", head: sha };
    }
    if (!refResponse.ok) {
      throw await this.errorFor(refResponse);
    }
    const refBody = (await refResponse.json()) as { object: { sha: string } };
    if (refBody.object.sha !== sha) {
      return { kind: "stale" };
    }
    return { kind: "ok", head: sha };
  }

  async getHead(): Promise<string> {
    const memo = this.headMemo;
    const response = await this.send(`/git/ref/heads/${MAIN_BRANCH}`, {
      method: "GET",
      ...(memo === null ? {} : { headers: { "If-None-Match": memo.etag } }),
    });
    if (response.status === 304 && memo !== null) {
      return memo.head;
    }
    if (response.status === 404 || response.status === 409) {
      throw new StorageError("NotFound", { status: response.status });
    }
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    const body = (await response.json()) as { object: { sha: string } };
    const etag = response.headers.get("etag");
    this.headMemo = etag === null ? null : { etag, head: body.object.sha };
    return body.object.sha;
  }

  async listTree(commitSha: string): Promise<TreeEntry[]> {
    const treeSha = await this.treeOf(commitSha);

    const treeResponse = await this.send(
      `/git/trees/${treeSha}?recursive=1`,
      { method: "GET" },
    );
    if (!treeResponse.ok) {
      throw await this.errorFor(treeResponse);
    }
    const treeBody = (await treeResponse.json()) as {
      truncated: boolean;
      tree: readonly { path: string; type: string; sha: string }[];
    };
    if (treeBody.truncated) {
      throw new StorageError("TreeTruncated", { status: treeResponse.status });
    }

    const entries: TreeEntry[] = treeBody.tree
      .filter(
        (
          entry,
        ): entry is { path: string; type: "blob" | "tree"; sha: string } =>
          entry.type === "blob" || entry.type === "tree",
      )
      .map((entry) => ({ path: entry.path, type: entry.type, sha: entry.sha }));
    entries.sort(byPath);
    return entries;
  }

  async readBlob(sha: string): Promise<string> {
    const cached = this.blobCache.get(sha);
    if (cached !== undefined) {
      return cached;
    }

    const response = await this.send(`/git/blobs/${sha}`, { method: "GET" });
    if (response.status === 404 || response.status === 409) {
      throw new StorageError("NotFound", { status: response.status });
    }
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    const body = (await response.json()) as { content: string };
    return this.cacheText(sha, body.content);
  }

  async readBlobBytes(sha: string): Promise<Uint8Array> {
    const response = await this.send(`/git/blobs/${sha}`, { method: "GET" });
    if (response.status === 404 || response.status === 409) {
      throw new StorageError("NotFound", { status: response.status });
    }
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    const body = (await response.json()) as { content: string };
    return decodeBase64Content(body.content);
  }

  private async createBlob(bytes: Uint8Array): Promise<string> {
    this.report("createBlob");
    const response = await this.send("/git/blobs", {
      method: "POST",
      body: { content: toBase64(bytes), encoding: "base64" },
    });
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    return ((await response.json()) as { sha: string }).sha;
  }

  private cacheText(sha: string, base64: string): string {
    const text = decodeBase64Text(base64);
    this.blobCache.set(sha, text);
    return text;
  }

  private async fetchCommitPage(
    pathOrUrl: string,
  ): Promise<{ items: CommitSummary[]; links: Map<string, string> }> {
    const response = await this.send(pathOrUrl, { method: "GET" });
    if ([404, 409, 422].includes(response.status)) {
      throw new StorageError("NotFound", { status: response.status });
    }
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    const body = (await response.json()) as readonly GitHubCommitListItem[];
    return {
      items: body.map((item) => ({
        sha: item.sha,
        parents: item.parents.map((parent) => parent.sha),
        message: item.commit.message,
        committedAt: parseCommittedAt(item.commit.committer?.date),
      })),
      links: parseLinkHeader(response.headers.get("link")),
    };
  }

  private commitsPath(
    request: { readonly from: string; readonly path: string },
    perPage: number,
    page: number,
  ): string {
    const query = new URLSearchParams({
      sha: request.from,
      path: request.path,
      per_page: String(perPage),
      page: String(page),
    });
    return `/commits?${query.toString()}`;
  }

  async listCommits(request: ListCommitsRequest): Promise<CommitSummary[]> {
    const limit = Math.max(0, request.limit);
    const perPage = Math.min(limit, MAX_COMMITS_PER_PAGE);
    const commits: CommitSummary[] = [];
    for (let page = 1; commits.length < limit; page++) {
      const { items } = await this.fetchCommitPage(
        this.commitsPath(request, perPage, page),
      );
      commits.push(...items);
      if (items.length < perPage) break;
    }
    return commits.slice(0, limit);
  }

  async findOldestCommit(
    request: FindOldestCommitRequest,
  ): Promise<CommitSummary | null> {
    const first = await this.fetchCommitPage(this.commitsPath(request, 1, 1));
    if (first.items.length === 0) return null;

    const lastUrl = first.links.get("last");
    if (lastUrl !== undefined) {
      const last = await this.fetchCommitPage(lastUrl);
      return last.items.at(-1) ?? first.items[0];
    }
    if (!first.links.has("next")) return first.items[0];

    let oldest = first.items[0];
    for (let page = 1; ; page++) {
      const { items } = await this.fetchCommitPage(
        this.commitsPath(request, MAX_COMMITS_PER_PAGE, page),
      );
      oldest = items.at(-1) ?? oldest;
      if (items.length < MAX_COMMITS_PER_PAGE) return oldest;
    }
  }

  async readFileAt(
    commitSha: string,
    path: string,
  ): Promise<FileAtCommit | null> {
    const response = await this.send(
      `/contents/${contentsPath(path)}?ref=${encodeURIComponent(commitSha)}`,
      { method: "GET" },
    );
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    const body = (await response.json()) as GitHubContentsBody | unknown[];
    if (Array.isArray(body) || body.type !== "file" || body.sha === undefined) {
      return null;
    }
    const blobSha = body.sha;
    // Files over 1 MB come without their content.
    if (body.encoding !== "base64" || body.content === undefined) {
      return { blobSha, text: await this.readBlob(blobSha) };
    }
    return { blobSha, text: this.cacheText(blobSha, body.content) };
  }

  async commit(request: CommitRequest): Promise<CommitResult> {
    let commitSha: string;
    try {
      commitSha = await this.createCommitObject(request);
    } catch (error) {
      // Only the ref update below touches main.
      throw isStorageError(error) ? withMainUnchanged(error) : error;
    }

    return this.updateMain(commitSha, {
      force: false,
      expected: request.parent,
      staleOn422: true,
    });
  }

  // The REST API has no compare-and-swap for a forced ref update, so main is
  // checked just before it. After a passphrase change only a device that
  // already has the new passphrase could commit in between.
  private async replaceHistory(
    request: ReplaceHistoryRequest,
  ): Promise<CommitResult> {
    let commitSha: string;
    try {
      commitSha = await this.createRootCommit(request);
      if ((await this.getHead()) !== request.head) return { kind: "stale" };
    } catch (error) {
      throw isStorageError(error) ? withMainUnchanged(error) : error;
    }

    return this.updateMain(commitSha, {
      force: true,
      expected: request.head,
      staleOn422: false,
    });
  }

  private async updateMain(
    sha: string,
    options: { force: boolean; expected: string; staleOn422: boolean },
  ): Promise<CommitResult> {
    this.report("updateRef");
    let response: Response;
    try {
      response = await this.send(`/git/refs/heads/${MAIN_BRANCH}`, {
        method: "PATCH",
        body: { sha, force: options.force },
      });
    } catch (error) {
      if (!isStorageError(error, "Network")) throw error;
      return this.settleRefUpdate(options.expected, sha, error);
    }
    if (options.staleOn422 && response.status === 422) {
      return { kind: "stale" };
    }
    if (!response.ok) {
      const error = await this.errorFor(response);
      if (response.status >= 500) {
        return this.settleRefUpdate(options.expected, sha, error);
      }
      throw withMainUnchanged(error);
    }
    return { kind: "ok", head: sha };
  }

  private async treeOf(commitSha: string): Promise<string> {
    const response = await this.send(`/git/commits/${commitSha}`, {
      method: "GET",
    });
    if (response.status === 404 || response.status === 409) {
      throw new StorageError("NotFound", { status: response.status });
    }
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    return ((await response.json()) as { tree: { sha: string } }).tree.sha;
  }

  private async createRootCommit(
    request: ReplaceHistoryRequest,
  ): Promise<string> {
    const tree = await this.treeOf(request.head);
    this.report("createCommit");
    const response = await this.send("/git/commits", {
      method: "POST",
      body: { message: request.message, tree, parents: [] },
    });
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    return ((await response.json()) as { sha: string }).sha;
  }

  private async createCommitObject(request: CommitRequest): Promise<string> {
    let tree = await this.treeOf(request.parent);
    const createdBlobShas = new Map<string, string>();
    for (const change of request.changes) {
      if (change.kind === "upsert-bytes") {
        createdBlobShas.set(change.path, await this.createBlob(change.bytes));
      }
    }
    const entries = request.changes.map((change) =>
      treeEntryFor(change, createdBlobShas),
    );
    for (const chunk of chunkTreeEntries(entries)) {
      this.report("createTree");
      const treeResponse = await this.send("/git/trees", {
        method: "POST",
        body: { base_tree: tree, tree: chunk },
      });
      if (!treeResponse.ok) {
        throw await this.errorFor(treeResponse);
      }
      tree = ((await treeResponse.json()) as { sha: string }).sha;
    }

    this.report("createCommit");
    const commitResponse = await this.send("/git/commits", {
      method: "POST",
      body: {
        message: request.message,
        tree,
        parents: [request.parent],
      },
    });
    if (!commitResponse.ok) {
      throw await this.errorFor(commitResponse);
    }
    return ((await commitResponse.json()) as { sha: string }).sha;
  }

  // A ref update whose response was lost either happened or never will, so
  // main tells which.
  private async settleRefUpdate(
    parent: string,
    commitSha: string,
    error: StorageError,
  ): Promise<CommitResult> {
    let head: string;
    try {
      head = await this.getHead();
    } catch {
      throw error;
    }
    if (head === commitSha) return { kind: "ok", head };
    if (head === parent) throw withMainUnchanged(error);
    throw error;
  }
}

import { utf8Encode } from "../../crypto/base64";
import { REPO_CONFIG_PATH } from "../../format/v1";
import { StorageError, isStorageError, withMainUnchanged } from "../errors";
import { byPath, defaultFetch } from "../forge-http";
import { gitBlobSha, gitBlobShaOfBytes } from "../git-blob-sha";
import type { AdapterCapabilities } from "../provider-capabilities";
import type { RepoCoordinatesOf } from "../repo-coordinates";
import type { ShareHost } from "../share-host";
import {
  ROOT_LISTING_LIMIT,
  type CommitFileChange,
  type CommitRequest,
  type CommitResult,
  type CommitSummary,
  type ContentCreatingOperation,
  type FileAtCommit,
  type FindOldestCommitRequest,
  type ListCommitsRequest,
  type ReplaceHistoryRequest,
  type RepoInspection,
  type RootEntry,
  type StorageAdapter,
  type StorageAdapterOptions,
  type TreeEntry,
} from "../storage-adapter";
import {
  NATIVE_CAPABILITIES,
  NATIVE_WRITE_LIMITS,
} from "./native-capabilities";
import { createNativeShareHost } from "./native-share-host";
import type { NotesRepoId } from "./notes-repo-id";
import {
  createStorageServiceClient,
  tokenVerifier,
  type CreateCommitBody,
  type StorageServiceChange,
  type StorageServiceClient,
  type StorageServiceCommit,
} from "./storage-service-client";

export interface NativeAdapterOptions extends StorageAdapterOptions {
  readonly serviceUrl: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export function createNativeAdapter(
  coordinates: RepoCoordinatesOf<"native">,
  options: NativeAdapterOptions,
): StorageAdapter {
  return new NativeAdapter(coordinates.notesRepoId, options);
}

/**
 * Upper bound for the serialised `changes` of a commit request; text beyond
 * it is uploaded as blobs first. The rest of the body (parent, message,
 * credentials) is bounded far below the 1 MiB left to the service's 7 MiB
 * request limit, so the plan depends on the changes alone.
 */
export const MAX_INLINE_CHANGES_BYTES = 6 * 1024 * 1024;

const MAX_COMMITS_PER_PAGE = 100;
const COMMIT_ID_PATTERN = /^[0-9a-f]{64}$/;
const BLOB_SHA_PATTERN = /^[0-9a-f]{40}$/;
const PLACEHOLDER_BLOB_SHA = "0".repeat(40);

interface PlannedChange {
  readonly change: CommitFileChange;
  /** Its content is uploaded as a blob before the commit request. */
  readonly upload: boolean;
}

function jsonBytes(value: unknown): number {
  return utf8Encode(JSON.stringify(value)).byteLength;
}

function referenceBytes(path: string): number {
  return jsonBytes({ kind: "put", path, blobSha: PLACEHOLDER_BLOB_SHA });
}

/**
 * Decides which text changes travel inline in the commit request; every
 * other text change, and every bytes change, is uploaded before it.
 */
function planCommit(changes: readonly CommitFileChange[]): PlannedChange[] {
  // As if every text change were uploaded: `[`, `]` and the commas, plus
  // each change as it would be serialised.
  let bytes = 1 + Math.max(changes.length, 1);
  for (const change of changes) {
    bytes +=
      change.kind === "delete"
        ? jsonBytes({ kind: "delete", path: change.path })
        : referenceBytes(change.path);
  }
  return changes.map((change) => {
    if (change.kind !== "upsert-text") {
      return { change, upload: change.kind === "upsert-bytes" };
    }
    const extra =
      jsonBytes({
        kind: "put-text",
        path: change.path,
        blobSha: PLACEHOLDER_BLOB_SHA,
        text: change.text,
      }) - referenceBytes(change.path);
    const upload = bytes + extra > MAX_INLINE_CHANGES_BYTES;
    if (!upload) bytes += extra;
    return { change, upload };
  });
}

function commitSummary(commit: StorageServiceCommit): CommitSummary {
  return {
    sha: commit.id,
    parents: [...commit.parents],
    message: commit.message,
    committedAt: commit.committedAt,
  };
}

class NativeAdapter implements StorageAdapter {
  readonly limits = NATIVE_WRITE_LIMITS;
  readonly shareHost: ShareHost;
  readonly capabilities: AdapterCapabilities = {
    atomicCommits: { kind: "native" },
    historyRemoval: {
      supported: true,
      replaceHistory: (request) => this.replaceHistory(request),
    },
    blobPreUpload: {
      supported: true,
      createBlob: (bytes) => this.uploadBlob(bytes),
    },
    observedRateLimit: { supported: false },
    sharing: NATIVE_CAPABILITIES.sharing,
    repositoryLink: NATIVE_CAPABILITIES.repositoryLink,
    dataDeletion: {
      by: "app",
      deleteNotesRepo: () => this.deleteNotesRepo(),
      notesRepoExists: () => this.notesRepoExists(),
    },
  };
  private readonly client: StorageServiceClient;
  private readonly onContentCreatingRequest: StorageAdapterOptions["onContentCreatingRequest"];
  private readonly blobTexts = new Map<string, string>();
  private authToken: string;
  // The auth token of a commit carrying credentials whose response was lost:
  // the service may have applied it and revoked `authToken`.
  private unconfirmedAuthToken: string | null = null;

  constructor(
    private readonly notesRepoId: NotesRepoId,
    options: NativeAdapterOptions,
  ) {
    this.authToken = options.accessToken;
    this.onContentCreatingRequest = options.onContentCreatingRequest;
    this.client = createStorageServiceClient({
      serviceUrl: options.serviceUrl,
      fetch: options.fetch ?? defaultFetch,
      now: options.now ?? Date.now,
    });
    this.shareHost = createNativeShareHost({
      client: this.client,
      notesRepoId,
      authToken: () => this.authToken,
      report: (operation) => this.report(operation),
    });
  }

  commitCost(changes: readonly CommitFileChange[]): number {
    return 1 + planCommit(changes).filter((step) => step.upload).length;
  }

  private report(operation: ContentCreatingOperation): void {
    this.onContentCreatingRequest?.({ operation });
  }

  private async authorized<T>(
    request: (authToken: string) => Promise<T>,
  ): Promise<T> {
    try {
      return await request(this.authToken);
    } catch (error) {
      const candidate = this.unconfirmedAuthToken;
      if (candidate === null || !isStorageError(error, "Unauthorized")) {
        throw error;
      }
      const result = await request(candidate);
      this.authToken = candidate;
      this.unconfirmedAuthToken = null;
      return result;
    }
  }

  async inspect(): Promise<RepoInspection> {
    let head: string;
    try {
      head = await this.getHead();
    } catch (error) {
      if (isStorageError(error, "NotFound")) {
        return { kind: "empty", canWrite: true };
      }
      throw error;
    }
    const config = await this.authorized((authToken) =>
      this.client.getFile(this.notesRepoId, authToken, {
        commit: head,
        path: REPO_CONFIG_PATH,
      }),
    );
    return {
      kind: "populated",
      canWrite: true,
      main: {
        head,
        repoConfigText: config?.text ?? null,
        rootEntries: config === null ? await this.listRootEntries(head) : null,
      },
    };
  }

  private async listRootEntries(commit: string): Promise<RootEntry[]> {
    const types = new Map<string, RootEntry["type"]>();
    let cursor: string | undefined;
    do {
      const page = await this.authorized((authToken) =>
        this.client.getTree(this.notesRepoId, authToken, { commit, cursor }),
      );
      for (const { path } of page.items) {
        const slash = path.indexOf("/");
        const name = slash === -1 ? path : path.slice(0, slash);
        if (!types.has(name)) types.set(name, slash === -1 ? "blob" : "tree");
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && types.size < ROOT_LISTING_LIMIT);
    return [...types].map(([name, type]) => ({ name, type }));
  }

  async initialize(configText: string, message: string): Promise<CommitResult> {
    const [verifier, blobSha] = await Promise.all([
      tokenVerifier(this.authToken),
      gitBlobSha(configText),
    ]);
    this.report("initialize");
    return this.client.createNotesRepo(this.notesRepoId, {
      publicParameters: configText,
      verifier,
      message,
      changes: [
        { kind: "put-text", path: REPO_CONFIG_PATH, blobSha, text: configText },
      ],
    });
  }

  getHead(): Promise<string> {
    return this.authorized((authToken) =>
      this.client.getHead(this.notesRepoId, authToken),
    );
  }

  async listTree(commitSha: string): Promise<TreeEntry[]> {
    if (!COMMIT_ID_PATTERN.test(commitSha)) {
      throw new StorageError("NotFound");
    }
    const entries: TreeEntry[] = [];
    const directories = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.authorized((authToken) =>
        this.client.getTree(this.notesRepoId, authToken, {
          commit: commitSha,
          cursor,
        }),
      );
      for (const { path, blobSha } of page.items) {
        entries.push({ path, type: "blob", sha: blobSha });
        for (
          let slash = path.indexOf("/");
          slash !== -1;
          slash = path.indexOf("/", slash + 1)
        ) {
          directories.add(path.slice(0, slash));
        }
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    for (const path of directories) {
      // The service stores no tree objects, so a directory has no sha.
      entries.push({ path, type: "tree", sha: "" });
    }
    return entries.sort(byPath);
  }

  async readBlob(sha: string): Promise<string> {
    const cached = this.blobTexts.get(sha);
    if (cached !== undefined) return cached;
    // Non-fatal decoding: a blob need not be valid UTF-8.
    const text = new TextDecoder("utf-8").decode(await this.readBlobBytes(sha));
    this.blobTexts.set(sha, text);
    return text;
  }

  async readBlobBytes(sha: string): Promise<Uint8Array> {
    if (!BLOB_SHA_PATTERN.test(sha)) {
      throw new StorageError("NotFound");
    }
    return this.authorized((authToken) =>
      this.client.getBlob(this.notesRepoId, authToken, sha),
    );
  }

  private async uploadBlob(bytes: Uint8Array): Promise<string> {
    const sha = await gitBlobShaOfBytes(bytes);
    this.report("createBlob");
    await this.authorized((authToken) =>
      this.client.putBlob(this.notesRepoId, authToken, sha, bytes),
    );
    return sha;
  }

  private async serviceChangeFor(
    step: PlannedChange,
  ): Promise<StorageServiceChange> {
    const { change } = step;
    switch (change.kind) {
      case "delete":
        return { kind: "delete", path: change.path };
      case "upsert-blob":
        return { kind: "put", path: change.path, blobSha: change.blobSha };
      case "upsert-bytes":
        return {
          kind: "put",
          path: change.path,
          blobSha: await this.uploadBlob(change.bytes),
        };
      case "upsert-text":
        if (!step.upload) {
          return {
            kind: "put-text",
            path: change.path,
            blobSha: await gitBlobSha(change.text),
            text: change.text,
          };
        }
        return {
          kind: "put",
          path: change.path,
          blobSha: await this.uploadBlob(utf8Encode(change.text)),
        };
    }
  }

  async commit(request: CommitRequest): Promise<CommitResult> {
    const changes: StorageServiceChange[] = [];
    try {
      for (const step of planCommit(request.changes)) {
        changes.push(await this.serviceChangeFor(step));
      }
    } catch (error) {
      throw isStorageError(error) ? withMainUnchanged(error) : error;
    }

    const { credentials } = request;
    const body: CreateCommitBody = {
      parent: request.parent,
      message: request.message,
      changes,
      ...(credentials === undefined
        ? {}
        : {
            publicParameters: credentials.publicParameters,
            verifier: await tokenVerifier(credentials.authToken),
          }),
    };
    this.report("createCommit");
    let result: CommitResult;
    try {
      result = await this.authorized((authToken) =>
        this.client.createCommit(this.notesRepoId, authToken, body),
      );
    } catch (error) {
      if (credentials !== undefined) {
        this.unconfirmedAuthToken = credentials.authToken;
      }
      throw error;
    }
    // The service revokes the old auth token in the same transaction.
    if (result.kind === "ok" && credentials !== undefined) {
      this.authToken = credentials.authToken;
      this.unconfirmedAuthToken = null;
    }
    return result;
  }

  private replaceHistory(
    request: ReplaceHistoryRequest,
  ): Promise<CommitResult> {
    this.report("createCommit");
    return this.authorized((authToken) =>
      this.client.replaceHistory(this.notesRepoId, authToken, {
        head: request.head,
        message: request.message,
      }),
    );
  }

  private deleteNotesRepo(): Promise<void> {
    this.report("deleteNotesRepo");
    return this.authorized((authToken) =>
      this.client.deleteNotesRepo(this.notesRepoId, authToken),
    );
  }

  private async notesRepoExists(): Promise<boolean> {
    try {
      await this.client.getPublicParameters(this.notesRepoId);
      return true;
    } catch (error) {
      if (isStorageError(error, "NotFound")) return false;
      throw error;
    }
  }

  async listCommits(request: ListCommitsRequest): Promise<CommitSummary[]> {
    const limit = Math.max(0, request.limit);
    const commits: CommitSummary[] = [];
    let cursor: string | undefined;
    while (commits.length < limit) {
      const page = await this.authorized((authToken) =>
        this.client.listCommits(this.notesRepoId, authToken, {
          from: request.from,
          path: request.path,
          cursor,
          limit: Math.min(limit - commits.length, MAX_COMMITS_PER_PAGE),
        }),
      );
      commits.push(...page.items.map(commitSummary));
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    return commits.slice(0, limit);
  }

  async findOldestCommit(
    request: FindOldestCommitRequest,
  ): Promise<CommitSummary | null> {
    const commit = await this.authorized((authToken) =>
      this.client.getOldestCommit(this.notesRepoId, authToken, {
        from: request.from,
        path: request.path,
      }),
    );
    return commit === null ? null : commitSummary(commit);
  }

  readFileAt(commitSha: string, path: string): Promise<FileAtCommit | null> {
    return this.authorized((authToken) =>
      this.client.getFile(this.notesRepoId, authToken, {
        commit: commitSha,
        path,
      }),
    );
  }
}

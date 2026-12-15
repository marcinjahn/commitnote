import { MAIN_BRANCH, REPO_CONFIG_PATH, SAVE_SUBJECT } from "../../format/v1";
import { StorageError } from "../errors";
import type {
  CommitFileChange,
  CommitRequest,
  CommitResult,
  CommitSummary,
  ContentCreatingRequest,
  FileAtCommit,
  FindOldestCommitRequest,
  StorageAdapter,
  StorageWriteLimits,
  ListCommitsRequest,
  ReplaceHistoryRequest,
  RepoInspection,
  RootEntry,
  TreeEntry,
} from "../storage-adapter";
import { shareContentFiles } from "../share-files";
import type { ShareHost } from "../share-host";
import type { ProviderId } from "../provider-id";
import type {
  AdapterCapabilities,
  ProviderCapabilities,
} from "../provider-capabilities";
import { GITHUB_DATA_DELETION } from "../github/github-capabilities";
import { fakeForgeCapabilities } from "./fake-forge-capabilities";
import {
  createFakeShareStore,
  DEFAULT_SHARE_PROVIDER,
  type FakeShareStore,
} from "./fake-share-store";
import {
  GITHUB_WRITE_LIMITS,
  gitHubCommitCost,
  gitHubTreeRequestCount,
} from "../github/github-adapter";
import {
  commitOnBranch,
  InMemoryGitRepo,
  type StoredCommit,
} from "./in-memory-git-repo";

export interface FakeForgeAdapterShares {
  readonly store: FakeShareStore;
  readonly provider: ProviderId;
}

export type FailableOperation =
  | "inspect"
  | "initialize"
  | "getHead"
  | "listTree"
  | "readBlob"
  | "readBlobBytes"
  | "commit"
  | "replaceHistory"
  | "createBlob"
  | "listCommits"
  | "findOldestCommit"
  | "readFileAt"
  | "createShare"
  | "updateShare"
  | "deleteShare"
  | "deleteNotesRepo";

function persistShare<T>(write: () => T): T {
  try {
    return write();
  } catch (error) {
    throw error instanceof StorageError ? error : new StorageError("Server");
  }
}

function toCommitSummary(sha: string, commit: StoredCommit): CommitSummary {
  return {
    sha,
    parents: commit.parent === null ? [] : [commit.parent],
    message: commit.message,
    committedAt: commit.committedAt,
  };
}

type StaleCapableOperation = "initialize" | "commit" | "replaceHistory";

function isStaleCapable(
  operation: FailableOperation,
): operation is StaleCapableOperation {
  return (
    operation === "initialize" ||
    operation === "commit" ||
    operation === "replaceHistory"
  );
}

/**
 * In-memory StorageAdapter used by tests and the fake-forge mode: no network.
 * Supports a simulated push from another device and one-shot error injection
 * so the layers above the forge can be exercised without a real backend.
 */
export class FakeForgeAdapter implements StorageAdapter {
  readonly repo: InMemoryGitRepo;
  readonly limits: StorageWriteLimits = GITHUB_WRITE_LIMITS;
  readonly shareHost: ShareHost;
  readonly capabilities: AdapterCapabilities;
  private readonly canWrite: boolean;
  private readonly defaultBranch: string;
  private readonly onContentCreatingRequest:
    ((request: ContentCreatingRequest) => void) | undefined;
  private readonly blobCache = new Map<string, string>();
  private readonly blobReadLog: string[] = [];
  private readonly onNotesRepoDeleted: (() => void) | undefined;
  private notesRepoDeleted = false;
  private getHeadCount = 0;
  private listTreeCount = 0;
  private readonly pendingFailures = new Map<
    FailableOperation,
    Array<StorageError | "stale">
  >();

  constructor(options?: {
    repo?: InMemoryGitRepo;
    canWrite?: boolean;
    defaultBranch?: string;
    onContentCreatingRequest?: (request: ContentCreatingRequest) => void;
    shares?: FakeForgeAdapterShares;
    capabilities?: ProviderCapabilities;
    /** Runs once, when the notes repo is deleted by this adapter or from outside. */
    onNotesRepoDeleted?: () => void;
  }) {
    this.onNotesRepoDeleted = options?.onNotesRepoDeleted;
    this.repo = options?.repo ?? new InMemoryGitRepo();
    this.canWrite = options?.canWrite ?? true;
    this.defaultBranch = options?.defaultBranch ?? MAIN_BRANCH;
    this.onContentCreatingRequest = options?.onContentCreatingRequest;
    const store = options?.shares?.store ?? createFakeShareStore();
    const provider = options?.shares?.provider ?? DEFAULT_SHARE_PROVIDER;
    const declared =
      options?.capabilities ?? fakeForgeCapabilities(20, GITHUB_DATA_DELETION);
    this.capabilities = {
      atomicCommits: { kind: "native" },
      historyRemoval: {
        supported: true,
        replaceHistory: (request) => this.replaceHistory(request),
      },
      blobPreUpload: {
        supported: true,
        createBlob: (bytes) => this.createBlob(bytes),
      },
      observedRateLimit: declared.observedRateLimit
        ? { supported: true, current: () => null }
        : { supported: false },
      sharing: declared.sharing,
      repositoryLink: declared.repositoryLink,
      dataDeletion:
        declared.dataDeletion.by === "app"
          ? {
              by: "app",
              deleteNotesRepo: () => this.deleteNotesRepo(),
              notesRepoExists: () => this.notesRepoExists(),
            }
          : declared.dataDeletion,
    };
    this.shareHost = {
      create: async (content) => {
        if (!this.canWrite) {
          throw new StorageError("Forbidden");
        }
        this.throwIfFailing("createShare");
        this.report({ operation: "createShare" });
        return persistShare(() =>
          store.create(provider, shareContentFiles(content)),
        );
      },
      update: async (locator, content) => {
        this.throwIfFailing("updateShare");
        this.report({ operation: "updateShare" });
        if (
          !persistShare(() =>
            store.update(locator, shareContentFiles(content)),
          )
        ) {
          throw new StorageError("NotFound");
        }
      },
      delete: async (locator) => {
        this.throwIfFailing("deleteShare");
        this.report({ operation: "deleteShare" });
        store.delete(locator);
      },
    };
  }

  private throwIfNotesRepoDeleted(): void {
    if (this.notesRepoDeleted) {
      throw new StorageError("NotFound", { message: "notes repo deleted" });
    }
  }

  private async deleteNotesRepo(): Promise<void> {
    this.throwIfFailing("deleteNotesRepo");
    this.throwIfNotesRepoDeleted();
    this.report({ operation: "deleteNotesRepo" });
    this.markNotesRepoDeleted();
  }

  /** Like the public parameters read: an ID that was never set up does not exist either. */
  private async notesRepoExists(): Promise<boolean> {
    if (this.notesRepoDeleted) return false;
    const head = this.repo.getRef(MAIN_BRANCH);
    return head !== undefined && (await this.readConfigAt(head)) !== null;
  }

  /**
   * Delete the notes repo as another device would: no failure injection, no
   * report, and a no-op when it is already deleted.
   */
  deleteNotesRepoFromAnotherDevice(): void {
    if (!this.notesRepoDeleted) this.markNotesRepoDeleted();
  }

  private markNotesRepoDeleted(): void {
    this.notesRepoDeleted = true;
    this.onNotesRepoDeleted?.();
  }

  async pushFromAnotherDevice(
    changes: readonly CommitFileChange[],
    message = SAVE_SUBJECT,
  ): Promise<string> {
    return commitOnBranch(this.repo, changes, message);
  }

  failNext(operation: FailableOperation, failure: StorageError | "stale"): void {
    if (failure === "stale" && !isStaleCapable(operation)) {
      throw new Error(
        `'stale' is only valid for 'initialize', 'commit' and 'replaceHistory', got '${operation}'`,
      );
    }
    const queue = this.pendingFailures.get(operation) ?? [];
    queue.push(failure);
    this.pendingFailures.set(operation, queue);
  }

  clearFailures(operation: FailableOperation): void {
    this.pendingFailures.delete(operation);
  }

  private takeFailure(
    operation: FailableOperation,
  ): StorageError | "stale" | undefined {
    const queue = this.pendingFailures.get(operation);
    return queue?.shift();
  }

  private takeErrorFailure(
    operation: Exclude<FailableOperation, StaleCapableOperation>,
  ): StorageError | undefined {
    const failure = this.takeFailure(operation);
    if (failure === undefined) {
      return undefined;
    }
    if (failure === "stale") {
      throw new Error(`unreachable: 'stale' queued for '${operation}'`);
    }
    return failure;
  }

  private throwIfFailing(
    operation: Exclude<FailableOperation, StaleCapableOperation>,
  ): void {
    const failure = this.takeErrorFailure(operation);
    if (failure !== undefined) {
      throw failure;
    }
  }

  private takeStaleOrThrow(operation: StaleCapableOperation): boolean {
    const failure = this.takeFailure(operation);
    if (failure === "stale") {
      return true;
    }
    if (failure !== undefined) {
      throw failure;
    }
    return false;
  }

  commitCost(changes: readonly CommitFileChange[]): number {
    return gitHubCommitCost(changes);
  }

  private report(request: ContentCreatingRequest): void {
    this.onContentCreatingRequest?.(request);
  }

  private async readConfigAt(commitSha: string): Promise<string | null> {
    const commit = this.repo.getCommit(commitSha);
    if (commit === undefined) {
      return null;
    }
    const files = this.repo.getTree(commit.tree);
    const sha = files?.get(REPO_CONFIG_PATH);
    if (sha === undefined) {
      return null;
    }
    return this.repo.getBlob(sha) ?? null;
  }

  async inspect(): Promise<RepoInspection> {
    this.throwIfNotesRepoDeleted();
    this.throwIfFailing("inspect");

    if (!this.repo.hasCommits()) {
      return { kind: "empty", canWrite: this.canWrite };
    }

    const head = this.repo.getRef(MAIN_BRANCH);
    if (head === undefined) {
      return { kind: "populated", canWrite: this.canWrite, main: null };
    }

    const repoConfigText = await this.readConfigAt(head);
    return {
      kind: "populated",
      canWrite: this.canWrite,
      main: {
        head,
        repoConfigText,
        rootEntries: repoConfigText === null ? this.rootEntriesAt(head) : null,
      },
    };
  }

  private rootEntriesAt(commitSha: string): RootEntry[] {
    const commit = this.repo.getCommit(commitSha);
    const files = commit === undefined ? undefined : this.repo.getTree(commit.tree);
    const entries = new Map<string, RootEntry>();
    for (const path of files?.keys() ?? []) {
      const slash = path.indexOf("/");
      const name = slash === -1 ? path : path.slice(0, slash);
      entries.set(name, { name, type: slash === -1 ? "blob" : "tree" });
    }
    return [...entries.values()].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
  }

  async initialize(configText: string, message: string): Promise<CommitResult> {
    this.throwIfNotesRepoDeleted();
    if (!this.canWrite) {
      throw new StorageError("Forbidden");
    }

    if (this.takeStaleOrThrow("initialize")) {
      return { kind: "stale" };
    }

    if (this.repo.hasCommits() || this.repo.getRef(MAIN_BRANCH) !== undefined) {
      return { kind: "stale" };
    }

    this.report({ operation: "initialize" });
    const treeSha = await this.repo.putTree(
      new Map([[REPO_CONFIG_PATH, await this.repo.putBlob(configText)]]),
    );
    const commitSha = await this.repo.putCommit({
      tree: treeSha,
      parent: null,
      message,
    });
    this.repo.setRef(this.defaultBranch, commitSha);

    if (this.defaultBranch !== MAIN_BRANCH) {
      this.report({ operation: "createRef" });
      this.repo.setRef(MAIN_BRANCH, commitSha);
    }

    return { kind: "ok", head: commitSha };
  }

  async getHead(): Promise<string> {
    this.throwIfNotesRepoDeleted();
    this.getHeadCount += 1;
    this.throwIfFailing("getHead");

    const head = this.repo.getRef(MAIN_BRANCH);
    if (head === undefined) {
      throw new StorageError("NotFound", {
        message: `branch '${MAIN_BRANCH}' not found`,
      });
    }
    return head;
  }

  async listTree(commitSha: string): Promise<TreeEntry[]> {
    this.throwIfNotesRepoDeleted();
    this.listTreeCount += 1;
    this.throwIfFailing("listTree");

    const commit = this.repo.getCommit(commitSha);
    if (commit === undefined) {
      throw new StorageError("NotFound", {
        message: `unknown commit ${commitSha}`,
      });
    }
    return this.repo.listTreeEntries(commit.tree);
  }

  get getHeadCalls(): number {
    return this.getHeadCount;
  }

  get listTreeCalls(): number {
    return this.listTreeCount;
  }

  get blobReads(): readonly string[] {
    return this.blobReadLog;
  }

  async readBlob(sha: string): Promise<string> {
    this.throwIfNotesRepoDeleted();
    this.blobReadLog.push(sha);
    const cached = this.blobCache.get(sha);
    if (cached !== undefined) {
      return cached;
    }

    this.throwIfFailing("readBlob");

    const text = this.repo.getBlob(sha);
    if (text === undefined) {
      throw new StorageError("NotFound", { message: `unknown blob ${sha}` });
    }
    this.blobCache.set(sha, text);
    return text;
  }

  async readBlobBytes(sha: string): Promise<Uint8Array> {
    this.throwIfNotesRepoDeleted();
    this.blobReadLog.push(sha);
    this.throwIfFailing("readBlobBytes");

    const bytes = this.repo.getBlobBytes(sha);
    if (bytes === undefined) {
      throw new StorageError("NotFound", { message: `unknown blob ${sha}` });
    }
    return bytes;
  }

  async listCommits(request: ListCommitsRequest): Promise<CommitSummary[]> {
    this.throwIfNotesRepoDeleted();
    this.throwIfFailing("listCommits");

    const touching = this.repo.commitsTouching(request.from, request.path);
    if (touching === undefined) {
      throw new StorageError("NotFound", {
        message: `unknown commit ${request.from}`,
      });
    }
    return touching
      .slice(0, Math.max(0, request.limit))
      .map(([sha, commit]) => toCommitSummary(sha, commit));
  }

  async findOldestCommit(
    request: FindOldestCommitRequest,
  ): Promise<CommitSummary | null> {
    this.throwIfNotesRepoDeleted();
    this.throwIfFailing("findOldestCommit");

    const touching = this.repo.commitsTouching(request.from, request.path);
    if (touching === undefined) {
      throw new StorageError("NotFound", {
        message: `unknown commit ${request.from}`,
      });
    }
    const oldest = touching.at(-1);
    return oldest === undefined ? null : toCommitSummary(...oldest);
  }

  async readFileAt(
    commitSha: string,
    path: string,
  ): Promise<FileAtCommit | null> {
    this.throwIfNotesRepoDeleted();
    this.throwIfFailing("readFileAt");

    const blobSha = this.repo.fileAt(commitSha, path);
    const text =
      blobSha === undefined ? undefined : this.repo.getBlob(blobSha);
    if (blobSha === undefined || text === undefined) {
      return null;
    }
    this.blobCache.set(blobSha, text);
    return { blobSha, text };
  }

  async commit(request: CommitRequest): Promise<CommitResult> {
    this.throwIfNotesRepoDeleted();
    if (!this.canWrite) {
      throw new StorageError("Forbidden");
    }

    if (this.takeStaleOrThrow("commit")) {
      return { kind: "stale" };
    }

    for (const change of request.changes) {
      if (change.kind === "upsert-bytes") this.report({ operation: "createBlob" });
    }
    for (let i = gitHubTreeRequestCount(request.changes); i > 0; i--) {
      this.report({ operation: "createTree" });
    }
    const parentCommit = this.repo.getCommit(request.parent);
    const newTreeSha = await this.repo.applyChanges(
      parentCommit?.tree ?? null,
      request.changes,
    );

    this.report({ operation: "createCommit" });
    const commitSha = await this.repo.putCommit({
      tree: newTreeSha,
      parent: request.parent,
      message: request.message,
    });

    this.report({ operation: "updateRef" });
    if (this.repo.getRef(MAIN_BRANCH) !== request.parent) {
      return { kind: "stale" };
    }
    this.repo.setRef(MAIN_BRANCH, commitSha);
    return { kind: "ok", head: commitSha };
  }

  private async createBlob(bytes: Uint8Array): Promise<string> {
    this.throwIfNotesRepoDeleted();
    if (!this.canWrite) {
      throw new StorageError("Forbidden");
    }
    this.throwIfFailing("createBlob");
    this.report({ operation: "createBlob" });
    return await this.repo.putBlobBytes(bytes);
  }

  private async replaceHistory(
    request: ReplaceHistoryRequest,
  ): Promise<CommitResult> {
    this.throwIfNotesRepoDeleted();
    if (!this.canWrite) {
      throw new StorageError("Forbidden");
    }

    if (this.takeStaleOrThrow("replaceHistory")) {
      return { kind: "stale" };
    }

    const head = this.repo.getCommit(request.head);
    if (head === undefined) {
      throw new StorageError("NotFound", {
        message: `unknown commit ${request.head}`,
      });
    }
    this.report({ operation: "createCommit" });
    const commitSha = await this.repo.putCommit({
      tree: head.tree,
      parent: null,
      message: request.message,
    });

    this.report({ operation: "updateRef" });
    if (this.repo.getRef(MAIN_BRANCH) !== request.head) {
      return { kind: "stale" };
    }
    this.repo.setRef(MAIN_BRANCH, commitSha);
    return { kind: "ok", head: commitSha };
  }
}

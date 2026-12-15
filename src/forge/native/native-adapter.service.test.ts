import { afterAll } from "vitest";
import { secureRandom } from "../../crypto/random";
import { REPO_CONFIG_PATH, SAVE_SUBJECT } from "../../format/v1";
import type {
  ContractOperation,
  ContractSeed,
  ContractShareOperation,
  ContractSubject,
  InjectedFailure,
  StorageAdapterContractHarness,
} from "../contract/storage-adapter-contract";
import { describeStorageAdapterContract } from "../contract/storage-adapter-contract";
import { isStorageError } from "../errors";
import { gitBlobSha, gitBlobShaOfBytes } from "../git-blob-sha";
import { shareImageFileName, SHARE_FILE } from "../share-files";
import { ShareReadError } from "../share-host";
import type {
  CommitFileChange,
  ContentCreatingRequest,
} from "../storage-adapter";
import { createNativeAdapter } from "./native-adapter";
import { NATIVE_CAPABILITIES } from "./native-capabilities";
import { createNativeShareReader } from "./native-share-reader";
import { generateNotesRepoId, type NotesRepoId } from "./notes-repo-id";
import {
  createStorageServiceClient,
  tokenVerifier,
  type StorageServiceChange,
  type StorageServiceClient,
} from "./storage-service-client";
import { jsonResponse } from "./testing/recording-fetch";

function storageServiceUrl(): string {
  const url = import.meta.env.STORAGE_SERVICE_URL as string | undefined;
  if (!url) {
    throw new Error(
      "STORAGE_SERVICE_URL must be the base URL of a running storage service; `just test-native-contract` starts one",
    );
  }
  return url.replace(/\/+$/, "");
}

const serviceUrl = storageServiceUrl();

const PLACEHOLDER_PUBLIC_PARAMETERS = "{}";

interface RequestMatch {
  readonly method: string;
  readonly pathPattern: RegExp;
}

const NOTES_REPO = String.raw`^/v1/notes-repos/[^/]+`;

const OPERATION_MATCH: Record<ContractOperation, RequestMatch> = {
  inspect: { method: "GET", pathPattern: new RegExp(`${NOTES_REPO}/head$`) },
  initialize: { method: "POST", pathPattern: new RegExp(`${NOTES_REPO}$`) },
  getHead: { method: "GET", pathPattern: new RegExp(`${NOTES_REPO}/head$`) },
  listTree: { method: "GET", pathPattern: new RegExp(`${NOTES_REPO}/tree$`) },
  readBlob: { method: "GET", pathPattern: new RegExp(`${NOTES_REPO}/blobs/`) },
  readBlobBytes: {
    method: "GET",
    pathPattern: new RegExp(`${NOTES_REPO}/blobs/`),
  },
  commit: { method: "POST", pathPattern: new RegExp(`${NOTES_REPO}/commits$`) },
  listCommits: {
    method: "GET",
    pathPattern: new RegExp(`${NOTES_REPO}/commits$`),
  },
  findOldestCommit: {
    method: "GET",
    pathPattern: new RegExp(`${NOTES_REPO}/commits/oldest$`),
  },
  readFileAt: {
    method: "GET",
    pathPattern: new RegExp(`${NOTES_REPO}/files$`),
  },
};

const SHARE_OPERATION_MATCH: Record<ContractShareOperation, RequestMatch> = {
  createShare: { method: "POST", pathPattern: /^\/v1\/shares$/ },
  updateShare: { method: "PUT", pathPattern: /^\/v1\/shares\/[^/]+$/ },
  deleteShare: { method: "DELETE", pathPattern: /^\/v1\/shares\/[^/]+$/ },
};

function requestOf(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): { method: string; path: string } {
  return {
    method: init?.method ?? "GET",
    path: new URL(String(input)).pathname,
  };
}

/** The parent a successful write gives its new head, or undefined for any other request. */
function parentOfWrite(
  method: string,
  path: string,
  body: unknown,
): string | null | undefined {
  if (method !== "POST") return undefined;
  if (new RegExp(`${NOTES_REPO}$`).test(path)) return null;
  if (new RegExp(`${NOTES_REPO}/replace-history$`).test(path)) return null;
  if (new RegExp(`${NOTES_REPO}/commits$`).test(path)) {
    return (JSON.parse(String(body)) as { parent: string }).parent;
  }
  return undefined;
}

/**
 * The service has no "read commit" operation, so the parent of every commit
 * created through the returned fetch is recorded in `parents`.
 */
function recordingCommitParents(
  fetchImpl: typeof fetch,
  parents: Map<string, string | null>,
): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, init);
    const { method, path } = requestOf(input, init);
    const parent = parentOfWrite(method, path, init?.body);
    if (parent !== undefined && response.ok) {
      const result = (await response.clone().json()) as {
        result: string;
        head: string;
      };
      if (result.result === "ok") parents.set(result.head, parent);
    }
    return response;
  };
}

function failureResponse(failure: InjectedFailure): Response {
  switch (failure.kind) {
    case "Unauthorized":
      return jsonResponse(401, { error: "unauthorized" });
    case "Forbidden":
      return jsonResponse(403, { error: "forbidden" });
    case "NotFound":
      return jsonResponse(404, { error: "not_found" });
    case "Server":
      return jsonResponse(500, { error: "server_error" });
    case "ServiceLimitReached":
      return jsonResponse(
        503,
        { error: "service_limit_reached" },
        { "Retry-After": String(failure.retryAfterSeconds) },
      );
    case "stale":
      return jsonResponse(409, { result: "stale" });
    case "Network":
    case "RateLimited":
      throw new Error(`${failure.kind} has no response`);
  }
}

/** A fetch whose next request matching an armed failure fails without reaching the service. */
function faultInjectingFetch(fetchImpl: typeof fetch): {
  readonly fetch: typeof fetch;
  arm(match: RequestMatch, failure: InjectedFailure): void;
} {
  const armed: { match: RequestMatch; failure: InjectedFailure }[] = [];
  return {
    async fetch(input, init) {
      const { method, path } = requestOf(input, init);
      const index = armed.findIndex(
        ({ match }) => match.method === method && match.pathPattern.test(path),
      );
      if (index === -1) return fetchImpl(input, init);
      const [{ failure }] = armed.splice(index, 1);
      if (failure.kind === "Network") throw new TypeError("fetch failed");
      return failureResponse(failure);
    },
    arm(match, failure) {
      if (failure.kind === "RateLimited") {
        throw new Error("Native storage throttles with ServiceLimitReached");
      }
      armed.push({ match, failure });
    },
  };
}

function randomAuthToken(): string {
  return Array.from(secureRandom(32), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

type FileContent = string | Uint8Array;

async function blobShaOf(content: FileContent): Promise<string> {
  return typeof content === "string"
    ? gitBlobSha(content)
    : gitBlobShaOfBytes(content);
}

class ServiceBackdoor {
  constructor(
    readonly client: StorageServiceClient,
    readonly notesRepoId: NotesRepoId,
    readonly authToken: string,
  ) {}

  async mainHead(): Promise<string | undefined> {
    try {
      return await this.client.getHead(this.notesRepoId, this.authToken);
    } catch (error) {
      if (isStorageError(error, "NotFound")) return undefined;
      throw error;
    }
  }

  async readFileBytesAtMain(path: string): Promise<Uint8Array | undefined> {
    const head = await this.mainHead();
    if (head === undefined) return undefined;
    let cursor: string | undefined;
    do {
      const page = await this.client.getTree(this.notesRepoId, this.authToken, {
        commit: head,
        cursor,
      });
      const entry = page.items.find((item) => item.path === path);
      if (entry !== undefined) {
        return this.client.getBlob(
          this.notesRepoId,
          this.authToken,
          entry.blobSha,
        );
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return undefined;
  }

  async serviceChange(
    path: string,
    content: FileContent,
  ): Promise<StorageServiceChange> {
    const blobSha = await blobShaOf(content);
    if (typeof content === "string") {
      return { kind: "put-text", path, blobSha, text: content };
    }
    await this.client.putBlob(
      this.notesRepoId,
      this.authToken,
      blobSha,
      content,
    );
    return { kind: "put", path, blobSha };
  }

  async commit(
    message: string,
    changes: readonly StorageServiceChange[],
  ): Promise<string> {
    const parent = await this.mainHead();
    if (parent === undefined) throw new Error("expected a notes repo");
    const result = await this.client.createCommit(
      this.notesRepoId,
      this.authToken,
      { parent, message, changes },
    );
    if (result.kind !== "ok") throw new Error("seed commit went stale");
    return result.head;
  }

  async pushFromAnotherDevice(
    changes: readonly CommitFileChange[],
  ): Promise<string> {
    const serviceChanges: StorageServiceChange[] = [];
    for (const change of changes) {
      switch (change.kind) {
        case "delete":
          serviceChanges.push({ kind: "delete", path: change.path });
          break;
        case "upsert-blob":
          serviceChanges.push({
            kind: "put",
            path: change.path,
            blobSha: change.blobSha,
          });
          break;
        case "upsert-text":
          serviceChanges.push(
            await this.serviceChange(change.path, change.text),
          );
          break;
        case "upsert-bytes":
          serviceChanges.push(
            await this.serviceChange(change.path, change.bytes),
          );
          break;
      }
    }
    return this.commit(SAVE_SUBJECT, serviceChanges);
  }

  async seed(seed: ContractSeed): Promise<void> {
    const [first, ...rest] = seed.commits;
    if (first === undefined) throw new Error("a seed needs a commit");
    const result = await this.client.createNotesRepo(this.notesRepoId, {
      publicParameters:
        first.files[REPO_CONFIG_PATH] ?? PLACEHOLDER_PUBLIC_PARAMETERS,
      verifier: await tokenVerifier(this.authToken),
      message: first.message,
      changes: await Promise.all(
        Object.entries(first.files).map(([path, text]) =>
          this.serviceChange(path, text),
        ),
      ),
    });
    if (result.kind !== "ok") throw new Error("the notes repo already exists");

    let previous = new Map<string, string>();
    for (const [path, text] of Object.entries(first.files)) {
      previous.set(path, await gitBlobSha(text));
    }
    // The first commit of a notes repo holds inline text only, so seeded
    // binary files of the first snapshot land in a second commit.
    const snapshots = [
      ...(Object.keys(first.binaryFiles ?? {}).length > 0 ? [first] : []),
      ...rest,
    ];
    for (const snapshot of snapshots) {
      const files: [string, FileContent][] = [
        ...Object.entries(snapshot.files),
        ...Object.entries(snapshot.binaryFiles ?? {}),
      ];
      const next = new Map<string, string>();
      const changes: StorageServiceChange[] = [];
      for (const [path, content] of files) {
        const blobSha = await blobShaOf(content);
        next.set(path, blobSha);
        if (previous.get(path) !== blobSha) {
          changes.push(await this.serviceChange(path, content));
        }
      }
      for (const path of previous.keys()) {
        if (!next.has(path)) changes.push({ kind: "delete", path });
      }
      await this.commit(snapshot.message, changes);
      previous = next;
    }
  }
}

const createdNotesRepos: ServiceBackdoor[] = [];

function newNotesRepo(): {
  backdoor: ServiceBackdoor;
  parents: Map<string, string | null>;
} {
  const parents = new Map<string, string | null>();
  const client = createStorageServiceClient({
    serviceUrl,
    fetch: recordingCommitParents(fetch, parents),
    now: Date.now,
  });
  const backdoor = new ServiceBackdoor(
    client,
    generateNotesRepoId(secureRandom),
    randomAuthToken(),
  );
  createdNotesRepos.push(backdoor);
  return { backdoor, parents };
}

// Notes repos that were never initialised answer 404, which is as good as deleted.
const ACCEPTED_DELETE_OUTCOMES = new Set(["204", "404"]);

// A full run creates about 100 notes repos, deleted one at a time at roughly 100 ms each.
const NOTES_REPO_CLEAN_UP_TIMEOUT_MS = 120_000;

afterAll(async () => {
  const outcomeCounts = new Map<string, number>();
  const count = (outcome: string) =>
    outcomeCounts.set(outcome, (outcomeCounts.get(outcome) ?? 0) + 1);
  for (const { notesRepoId, authToken } of createdNotesRepos) {
    try {
      const response = await fetch(
        `${serviceUrl}/v1/notes-repos/${notesRepoId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${authToken}` },
        },
      );
      count(String(response.status));
    } catch {
      count("network failure");
    }
  }
  const failures = [...outcomeCounts].filter(
    ([outcome]) => !ACCEPTED_DELETE_OUTCOMES.has(outcome),
  );
  if (failures.length > 0) {
    const summary = failures
      .map(([outcome, repos]) => `${repos} x ${outcome}`)
      .join(", ");
    throw new Error(
      `Deleting the notes repos the tests created failed: ${summary}`,
    );
  }
}, NOTES_REPO_CLEAN_UP_TIMEOUT_MS);

function buildSubject(
  backdoor: ServiceBackdoor,
  parents: Map<string, string | null>,
): ContractSubject {
  const faults = faultInjectingFetch(recordingCommitParents(fetch, parents));
  const contentCreatingRequests: ContentCreatingRequest[] = [];
  const adapter = createNativeAdapter(
    { provider: "native", notesRepoId: backdoor.notesRepoId },
    {
      accessToken: backdoor.authToken,
      serviceUrl,
      fetch: faults.fetch,
      onContentCreatingRequest: (request) =>
        contentCreatingRequests.push(request),
    },
  );
  const subject: ContractSubject = {
    adapter,
    contentCreatingRequests,
    pushFromAnotherDevice: (changes) => backdoor.pushFromAnotherDevice(changes),
    failNext: (operation, failure) =>
      faults.arm(OPERATION_MATCH[operation], failure),
    failNextShare: (operation, failure) =>
      faults.arm(SHARE_OPERATION_MATCH[operation], failure),
    async readFileAtMain(path) {
      const bytes = await backdoor.readFileBytesAtMain(path);
      return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
    },
    readFileBytesAtMain: (path) => backdoor.readFileBytesAtMain(path),
    mainHead: () => backdoor.mainHead(),
    commitParent: async (sha) => parents.get(sha),
  };
  return subject;
}

function isShareNotFound(error: unknown): boolean {
  return error instanceof ShareReadError && error.kind === "notFound";
}

const harness: StorageAdapterContractHarness = {
  capabilities: NATIVE_CAPABILITIES,
  unknownCommitId: "0".repeat(64),
  scenarios: {
    readOnlyRepos: false,
    branches: false,
    seededCommitTimes: false,
  },
  throttling: "ServiceLimitReached",

  async readShare(_subject, locator) {
    if (locator.provider !== "native") throw new Error("unexpected provider");
    const reader = createNativeShareReader({ serviceUrl, fetch });
    let share;
    try {
      share = await reader.read(locator);
    } catch (error) {
      if (isShareNotFound(error)) return null;
      throw error;
    }
    const files: Record<string, string> = { [SHARE_FILE]: share.envelope };
    for (let index = 0; ; index++) {
      const file = shareImageFileName(index);
      try {
        files[file] = await share.readImageFile(file);
      } catch (error) {
        if (isShareNotFound(error)) return files;
        throw error;
      }
    }
  },

  async createEmpty() {
    const { backdoor, parents } = newNotesRepo();
    return buildSubject(backdoor, parents);
  },

  async createPopulated(seed) {
    const { backdoor, parents } = newNotesRepo();
    await backdoor.seed(seed);
    return buildSubject(backdoor, parents);
  },
};

describeStorageAdapterContract(
  "NativeAdapter against the storage service",
  harness,
);

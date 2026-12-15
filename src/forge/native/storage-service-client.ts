import { asBufferSource, utf8Encode } from "../../crypto/base64";
import { StorageError } from "../errors";

export type StorageServiceChange =
  | { readonly kind: "put"; readonly path: string; readonly blobSha: string }
  | {
      readonly kind: "put-text";
      readonly path: string;
      readonly blobSha: string;
      readonly text: string;
    }
  | { readonly kind: "delete"; readonly path: string };

export type StorageServiceWriteResult =
  { readonly kind: "ok"; readonly head: string } | { readonly kind: "stale" };

export interface StorageServiceCommit {
  readonly id: string;
  readonly parents: readonly string[];
  readonly message: string;
  /** Milliseconds since the Unix epoch. */
  readonly committedAt: number;
}

export interface StorageServiceTreeEntry {
  readonly path: string;
  readonly blobSha: string;
}

export interface StorageServicePage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface StorageServiceFile {
  readonly blobSha: string;
  readonly text: string;
}

export interface CreateNotesRepoBody {
  readonly publicParameters: string;
  readonly verifier: string;
  readonly message: string;
  readonly changes: readonly StorageServiceChange[];
}

export interface CreateCommitBody {
  readonly parent: string;
  readonly message: string;
  readonly changes: readonly StorageServiceChange[];
  /** A passphrase change sends both or neither. */
  readonly publicParameters?: string;
  readonly verifier?: string;
}

export interface CreateShareBody {
  readonly notesRepoId: string;
  readonly writeVerifier: string;
  readonly envelope: string;
  readonly imageCount: number;
}

export interface StorageServiceShareContent {
  readonly envelope: string;
  readonly imageCount: number;
}

export interface StorageServiceClient {
  createNotesRepo(
    notesRepoId: string,
    body: CreateNotesRepoBody,
  ): Promise<StorageServiceWriteResult>;
  getPublicParameters(notesRepoId: string): Promise<string>;
  deleteNotesRepo(notesRepoId: string, authToken: string): Promise<void>;
  getHead(notesRepoId: string, authToken: string): Promise<string>;
  getTree(
    notesRepoId: string,
    authToken: string,
    query: { commit: string; cursor?: string; limit?: number },
  ): Promise<StorageServicePage<StorageServiceTreeEntry>>;
  getBlob(
    notesRepoId: string,
    authToken: string,
    blobSha: string,
  ): Promise<Uint8Array>;
  putBlob(
    notesRepoId: string,
    authToken: string,
    blobSha: string,
    bytes: Uint8Array,
  ): Promise<void>;
  createCommit(
    notesRepoId: string,
    authToken: string,
    body: CreateCommitBody,
  ): Promise<StorageServiceWriteResult>;
  listCommits(
    notesRepoId: string,
    authToken: string,
    query: { from: string; path: string; cursor?: string; limit?: number },
  ): Promise<StorageServicePage<StorageServiceCommit>>;
  getOldestCommit(
    notesRepoId: string,
    authToken: string,
    query: { from: string; path: string },
  ): Promise<StorageServiceCommit | null>;
  getFile(
    notesRepoId: string,
    authToken: string,
    query: { commit: string; path: string },
  ): Promise<StorageServiceFile | null>;
  replaceHistory(
    notesRepoId: string,
    authToken: string,
    body: { head: string; message: string },
  ): Promise<StorageServiceWriteResult>;
  createShare(authToken: string, body: CreateShareBody): Promise<string>;
  updateShare(
    shareId: string,
    writeSecret: string,
    content: StorageServiceShareContent,
  ): Promise<void>;
  deleteShare(shareId: string, writeSecret: string): Promise<void>;
  putShareImage(
    shareId: string,
    writeSecret: string,
    imageIndex: number,
    bytes: Uint8Array,
  ): Promise<void>;
}

export interface StorageServiceClientOptions {
  /** An origin, without a trailing slash. */
  readonly serviceUrl: string;
  readonly fetch: typeof fetch;
  readonly now: () => number;
}

/** The verifier the service stores for an auth token or a share write secret. */
export async function tokenVerifier(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    asBufferSource(utf8Encode(token)),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const DAY_MS = 86_400_000;

function untilNextUtcMidnight(now: () => number): number {
  return DAY_MS - (((now() % DAY_MS) + DAY_MS) % DAY_MS);
}

function serviceLimitRetryAfterMs(
  response: Response,
  now: () => number,
): number {
  const header = response.headers.get("retry-after")?.trim();
  if (header !== undefined && header !== "") {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  }
  return untilNextUtcMidnight(now);
}

function serviceErrorCode(body: string): string | null {
  try {
    const parsed: unknown = JSON.parse(body);
    if (isRecord(parsed) && typeof parsed.error === "string") {
      return parsed.error;
    }
  } catch {
    // not the service's JSON
  }
  return null;
}

/**
 * Maps a response the service did not answer successfully, or whose body is
 * unusable, to a StorageError. When the platform's daily request allowance is
 * used up, Cloudflare answers with its own Error 1027 page instead of the
 * service, with a status the contract does not define.
 */
export function storageServiceErrorFor(
  response: Response,
  body: string,
  now: () => number,
): StorageError {
  const status = response.status;
  const code = serviceErrorCode(body);
  const serviceLimitReached = () =>
    new StorageError("ServiceLimitReached", {
      status,
      retryAfterMs: serviceLimitRetryAfterMs(response, now),
    });

  if (code === null && (status === 429 || /\b1027\b/.test(body))) {
    return serviceLimitReached();
  }
  switch (status) {
    case 401:
      return new StorageError("Unauthorized", { status });
    case 403:
      return new StorageError("Forbidden", { status });
    case 404:
      return new StorageError("NotFound", { status });
    case 413:
      return new StorageError("TooLarge", { status });
    case 429:
      return serviceLimitReached();
    case 503:
      return code === "service_limit_reached"
        ? serviceLimitReached()
        : new StorageError("Server", { status });
    case 507:
      return new StorageError("StorageFull", { status });
    default:
      return new StorageError("Server", { status });
  }
}

function malformedResponse(): StorageError {
  return new StorageError("Server");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isCommit(value: unknown): value is StorageServiceCommit {
  return (
    isRecord(value) &&
    isString(value.id) &&
    Array.isArray(value.parents) &&
    value.parents.every(isString) &&
    isString(value.message) &&
    typeof value.committedAt === "number" &&
    Number.isFinite(value.committedAt)
  );
}

function isTreeEntry(value: unknown): value is StorageServiceTreeEntry {
  return isRecord(value) && isString(value.path) && isString(value.blobSha);
}

function isNextCursor(value: unknown): value is string | null {
  return value === null || isString(value);
}

type JsonBody = Record<string, unknown>;

interface RequestSpec {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number | undefined>>;
  readonly token?: string;
  readonly json?: unknown;
  readonly bytes?: Uint8Array;
}

export function createStorageServiceClient(
  options: StorageServiceClientOptions,
): StorageServiceClient {
  const { serviceUrl, fetch: fetchImpl, now } = options;

  function urlFor(path: string, query: RequestSpec["query"]): string {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined) params.set(name, String(value));
    }
    const search = params.toString();
    return `${serviceUrl}/v1${path}${search === "" ? "" : `?${search}`}`;
  }

  async function send(spec: RequestSpec): Promise<Response> {
    const headers: Record<string, string> = {};
    if (spec.token !== undefined) {
      headers.Authorization = `Bearer ${spec.token}`;
    }
    const init: RequestInit = {
      method: spec.method,
      headers,
      cache: "no-store",
    };
    if (spec.json !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(spec.json);
    } else if (spec.bytes !== undefined) {
      headers["Content-Type"] = "application/octet-stream";
      init.body = asBufferSource(spec.bytes);
    }
    try {
      return await fetchImpl(urlFor(spec.path, spec.query), init);
    } catch (cause) {
      throw new StorageError("Network", { cause });
    }
  }

  async function textOf(response: Response): Promise<string> {
    try {
      return await response.text();
    } catch (cause) {
      throw new StorageError("Network", { cause });
    }
  }

  async function failure(response: Response): Promise<StorageError> {
    return storageServiceErrorFor(response, await textOf(response), now);
  }

  async function readJson(response: Response): Promise<JsonBody> {
    const text = await textOf(response);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw storageServiceErrorFor(response, text, now);
    }
    if (!isRecord(parsed)) {
      throw storageServiceErrorFor(response, text, now);
    }
    return parsed;
  }

  async function requestJson(spec: RequestSpec): Promise<JsonBody> {
    const response = await send(spec);
    if (!response.ok) throw await failure(response);
    return readJson(response);
  }

  async function requestNoContent(spec: RequestSpec): Promise<void> {
    const response = await send(spec);
    if (!response.ok) throw await failure(response);
  }

  async function requestBytes(spec: RequestSpec): Promise<Uint8Array> {
    const response = await send(spec);
    if (!response.ok) throw await failure(response);
    // The service answers raw bytes; an HTML page here is the platform's.
    if (response.headers.get("content-type")?.includes("text/html")) {
      throw await failure(response);
    }
    try {
      return new Uint8Array(await response.arrayBuffer());
    } catch (cause) {
      throw new StorageError("Network", { cause });
    }
  }

  async function requestWrite(
    spec: RequestSpec,
  ): Promise<StorageServiceWriteResult> {
    const response = await send(spec);
    if (response.status === 409) {
      const text = await textOf(response);
      try {
        const parsed: unknown = JSON.parse(text);
        if (isRecord(parsed) && parsed.result === "stale") {
          return { kind: "stale" };
        }
      } catch {
        // mapped below
      }
      throw storageServiceErrorFor(response, text, now);
    }
    if (!response.ok) throw await failure(response);
    const body = await readJson(response);
    if (body.result !== "ok" || !isString(body.head)) {
      throw malformedResponse();
    }
    return { kind: "ok", head: body.head };
  }

  const repoPath = (notesRepoId: string, rest = "") =>
    `/notes-repos/${encodeURIComponent(notesRepoId)}${rest}`;
  const sharePath = (shareId: string, rest = "") =>
    `/shares/${encodeURIComponent(shareId)}${rest}`;
  const imagePath = (shareId: string, imageIndex: number) =>
    sharePath(shareId, `/images/${encodeURIComponent(String(imageIndex))}`);

  return {
    createNotesRepo: (notesRepoId, body) =>
      requestWrite({ method: "POST", path: repoPath(notesRepoId), json: body }),

    async getPublicParameters(notesRepoId) {
      const body = await requestJson({
        method: "GET",
        path: repoPath(notesRepoId, "/public-parameters"),
      });
      if (!isString(body.publicParameters)) throw malformedResponse();
      return body.publicParameters;
    },

    deleteNotesRepo: (notesRepoId, authToken) =>
      requestNoContent({
        method: "DELETE",
        path: repoPath(notesRepoId),
        token: authToken,
      }),

    async getHead(notesRepoId, authToken) {
      const body = await requestJson({
        method: "GET",
        path: repoPath(notesRepoId, "/head"),
        token: authToken,
      });
      if (!isString(body.head)) throw malformedResponse();
      return body.head;
    },

    async getTree(notesRepoId, authToken, query) {
      const body = await requestJson({
        method: "GET",
        path: repoPath(notesRepoId, "/tree"),
        query,
        token: authToken,
      });
      if (
        !Array.isArray(body.entries) ||
        !body.entries.every(isTreeEntry) ||
        !isNextCursor(body.nextCursor)
      ) {
        throw malformedResponse();
      }
      return { items: body.entries, nextCursor: body.nextCursor };
    },

    getBlob: (notesRepoId, authToken, blobSha) =>
      requestBytes({
        method: "GET",
        path: repoPath(notesRepoId, `/blobs/${encodeURIComponent(blobSha)}`),
        token: authToken,
      }),

    putBlob: (notesRepoId, authToken, blobSha, bytes) =>
      requestNoContent({
        method: "PUT",
        path: repoPath(notesRepoId, `/blobs/${encodeURIComponent(blobSha)}`),
        token: authToken,
        bytes,
      }),

    createCommit: (notesRepoId, authToken, body) =>
      requestWrite({
        method: "POST",
        path: repoPath(notesRepoId, "/commits"),
        token: authToken,
        json: body,
      }),

    async listCommits(notesRepoId, authToken, query) {
      const body = await requestJson({
        method: "GET",
        path: repoPath(notesRepoId, "/commits"),
        query,
        token: authToken,
      });
      if (
        !Array.isArray(body.commits) ||
        !body.commits.every(isCommit) ||
        !isNextCursor(body.nextCursor)
      ) {
        throw malformedResponse();
      }
      return { items: body.commits, nextCursor: body.nextCursor };
    },

    async getOldestCommit(notesRepoId, authToken, query) {
      const body = await requestJson({
        method: "GET",
        path: repoPath(notesRepoId, "/commits/oldest"),
        query,
        token: authToken,
      });
      if (body.commit === null) return null;
      if (!isCommit(body.commit)) throw malformedResponse();
      return body.commit;
    },

    async getFile(notesRepoId, authToken, query) {
      const body = await requestJson({
        method: "GET",
        path: repoPath(notesRepoId, "/files"),
        query,
        token: authToken,
      });
      const file = body.file;
      if (file === null) return null;
      if (!isRecord(file) || !isString(file.blobSha) || !isString(file.text)) {
        throw malformedResponse();
      }
      return { blobSha: file.blobSha, text: file.text };
    },

    replaceHistory: (notesRepoId, authToken, body) =>
      requestWrite({
        method: "POST",
        path: repoPath(notesRepoId, "/replace-history"),
        token: authToken,
        json: body,
      }),

    async createShare(authToken, body) {
      const result = await requestJson({
        method: "POST",
        path: "/shares",
        token: authToken,
        json: body,
      });
      if (!isString(result.shareId)) throw malformedResponse();
      return result.shareId;
    },

    updateShare: (shareId, writeSecret, content) =>
      requestNoContent({
        method: "PUT",
        path: sharePath(shareId),
        token: writeSecret,
        json: { envelope: content.envelope, imageCount: content.imageCount },
      }),

    deleteShare: (shareId, writeSecret) =>
      requestNoContent({
        method: "DELETE",
        path: sharePath(shareId),
        token: writeSecret,
      }),

    putShareImage: (shareId, writeSecret, imageIndex, bytes) =>
      requestNoContent({
        method: "PUT",
        path: imagePath(shareId, imageIndex),
        token: writeSecret,
        bytes,
      }),
  };
}

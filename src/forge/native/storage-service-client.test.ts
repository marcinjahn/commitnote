import { describe, expect, it } from "vitest";
import { StorageError } from "../errors";
import {
  createStorageServiceClient,
  storageServiceErrorFor,
  tokenVerifier,
  type StorageServiceClient,
} from "./storage-service-client";
import {
  jsonResponse,
  noContent,
  recordingFetch,
  type FakeResponder,
} from "./testing/recording-fetch";

const SERVICE_URL = "http://127.0.0.1:4174";
const REPO = "0123456789abcdefghjkmnpqrstv";
const TOKEN = "auth-token-0123456789";
const SECRET = "write-secret-0123456789";
const COMMIT = "c".repeat(64);
const BLOB = "b".repeat(40);
const SHARE = "5".repeat(64);
// One hour before 00:00 UTC.
const NOW = Date.UTC(2026, 11, 15, 23, 0, 0);
const HOUR = 3_600_000;

function clientWith(respond: FakeResponder) {
  const recording = recordingFetch(respond);
  const client = createStorageServiceClient({
    serviceUrl: SERVICE_URL,
    fetch: recording.fetch,
    now: () => NOW,
  });
  return { client, requests: recording.requests };
}

function htmlResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=UTF-8" },
  });
}

const ERROR_1027_PAGE =
  "<!DOCTYPE html><html><head><title>Worker exceeded resource limits</title></head>" +
  "<body><span>Error code: 1027</span><p>This website has been temporarily rate limited</p></body></html>";

describe("createStorageServiceClient requests", () => {
  interface Case {
    readonly name: string;
    readonly call: (client: StorageServiceClient) => Promise<unknown>;
    readonly response: Response;
    readonly method: string;
    readonly path: string;
    readonly query?: Record<string, string>;
    readonly authorization: string | null;
    readonly json?: unknown;
    readonly bytes?: Uint8Array;
    readonly result: unknown;
  }
  const bytes = new Uint8Array([0, 1, 255]);
  const commit = {
    id: COMMIT,
    parents: [],
    message: "m",
    committedAt: 1_700_000_000_000,
  };
  const cases: Case[] = [
    {
      name: "createNotesRepo",
      call: (client) =>
        client.createNotesRepo(REPO, {
          publicParameters: "p",
          verifier: "v".repeat(64),
          message: "m",
          changes: [{ kind: "put-text", path: "a", blobSha: BLOB, text: "t" }],
        }),
      response: jsonResponse(201, { result: "ok", head: COMMIT }),
      method: "POST",
      path: `/v1/notes-repos/${REPO}`,
      authorization: null,
      json: {
        publicParameters: "p",
        verifier: "v".repeat(64),
        message: "m",
        changes: [{ kind: "put-text", path: "a", blobSha: BLOB, text: "t" }],
      },
      result: { kind: "ok", head: COMMIT },
    },
    {
      name: "getPublicParameters",
      call: (client) => client.getPublicParameters(REPO),
      response: jsonResponse(200, { publicParameters: "p" }),
      method: "GET",
      path: `/v1/notes-repos/${REPO}/public-parameters`,
      authorization: null,
      result: "p",
    },
    {
      name: "getHead",
      call: (client) => client.getHead(REPO, TOKEN),
      response: jsonResponse(200, { head: COMMIT }),
      method: "GET",
      path: `/v1/notes-repos/${REPO}/head`,
      authorization: `Bearer ${TOKEN}`,
      result: COMMIT,
    },
    {
      name: "getTree",
      call: (client) =>
        client.getTree(REPO, TOKEN, {
          commit: COMMIT,
          cursor: "a b",
          limit: 5,
        }),
      response: jsonResponse(200, {
        entries: [{ path: "a b", blobSha: BLOB }],
        nextCursor: "a b",
      }),
      method: "GET",
      path: `/v1/notes-repos/${REPO}/tree`,
      query: { commit: COMMIT, cursor: "a b", limit: "5" },
      authorization: `Bearer ${TOKEN}`,
      result: { items: [{ path: "a b", blobSha: BLOB }], nextCursor: "a b" },
    },
    {
      name: "getBlob",
      call: (client) => client.getBlob(REPO, TOKEN, BLOB),
      response: new Response(bytes, {
        headers: { "Content-Type": "application/octet-stream" },
      }),
      method: "GET",
      path: `/v1/notes-repos/${REPO}/blobs/${BLOB}`,
      authorization: `Bearer ${TOKEN}`,
      result: bytes,
    },
    {
      name: "putBlob",
      call: (client) => client.putBlob(REPO, TOKEN, BLOB, bytes),
      response: noContent(),
      method: "PUT",
      path: `/v1/notes-repos/${REPO}/blobs/${BLOB}`,
      authorization: `Bearer ${TOKEN}`,
      bytes,
      result: undefined,
    },
    {
      name: "createCommit",
      call: (client) =>
        client.createCommit(REPO, TOKEN, {
          parent: COMMIT,
          message: "m",
          changes: [{ kind: "delete", path: "a" }],
        }),
      response: jsonResponse(200, { result: "ok", head: "d".repeat(64) }),
      method: "POST",
      path: `/v1/notes-repos/${REPO}/commits`,
      authorization: `Bearer ${TOKEN}`,
      json: {
        parent: COMMIT,
        message: "m",
        changes: [{ kind: "delete", path: "a" }],
      },
      result: { kind: "ok", head: "d".repeat(64) },
    },
    {
      name: "listCommits",
      call: (client) =>
        client.listCommits(REPO, TOKEN, {
          from: COMMIT,
          path: "dir/n.md",
          cursor: "7",
          limit: 3,
        }),
      response: jsonResponse(200, { commits: [commit], nextCursor: null }),
      method: "GET",
      path: `/v1/notes-repos/${REPO}/commits`,
      query: { from: COMMIT, path: "dir/n.md", cursor: "7", limit: "3" },
      authorization: `Bearer ${TOKEN}`,
      result: { items: [commit], nextCursor: null },
    },
    {
      name: "getOldestCommit",
      call: (client) =>
        client.getOldestCommit(REPO, TOKEN, { from: COMMIT, path: "n.md" }),
      response: jsonResponse(200, { commit }),
      method: "GET",
      path: `/v1/notes-repos/${REPO}/commits/oldest`,
      query: { from: COMMIT, path: "n.md" },
      authorization: `Bearer ${TOKEN}`,
      result: commit,
    },
    {
      name: "getFile",
      call: (client) =>
        client.getFile(REPO, TOKEN, { commit: COMMIT, path: "a&b.md" }),
      response: jsonResponse(200, { file: { blobSha: BLOB, text: "t" } }),
      method: "GET",
      path: `/v1/notes-repos/${REPO}/files`,
      query: { commit: COMMIT, path: "a&b.md" },
      authorization: `Bearer ${TOKEN}`,
      result: { blobSha: BLOB, text: "t" },
    },
    {
      name: "replaceHistory",
      call: (client) =>
        client.replaceHistory(REPO, TOKEN, { head: COMMIT, message: "m" }),
      response: jsonResponse(200, { result: "ok", head: "e".repeat(64) }),
      method: "POST",
      path: `/v1/notes-repos/${REPO}/replace-history`,
      authorization: `Bearer ${TOKEN}`,
      json: { head: COMMIT, message: "m" },
      result: { kind: "ok", head: "e".repeat(64) },
    },
    {
      name: "createShare",
      call: (client) =>
        client.createShare(TOKEN, {
          notesRepoId: REPO,
          writeVerifier: "w".repeat(64),
          envelope: "env",
          imageCount: 2,
        }),
      response: jsonResponse(201, { shareId: SHARE }),
      method: "POST",
      path: "/v1/shares",
      authorization: `Bearer ${TOKEN}`,
      json: {
        notesRepoId: REPO,
        writeVerifier: "w".repeat(64),
        envelope: "env",
        imageCount: 2,
      },
      result: SHARE,
    },
    {
      name: "updateShare",
      call: (client) =>
        client.updateShare(SHARE, SECRET, { envelope: "env", imageCount: 0 }),
      response: noContent(),
      method: "PUT",
      path: `/v1/shares/${SHARE}`,
      authorization: `Bearer ${SECRET}`,
      json: { envelope: "env", imageCount: 0 },
      result: undefined,
    },
    {
      name: "deleteNotesRepo",
      call: (client) => client.deleteNotesRepo(REPO, TOKEN),
      response: noContent(),
      method: "DELETE",
      path: `/v1/notes-repos/${REPO}`,
      authorization: `Bearer ${TOKEN}`,
      result: undefined,
    },
    {
      name: "deleteShare",
      call: (client) => client.deleteShare(SHARE, SECRET),
      response: noContent(),
      method: "DELETE",
      path: `/v1/shares/${SHARE}`,
      authorization: `Bearer ${SECRET}`,
      result: undefined,
    },
    {
      name: "putShareImage",
      call: (client) => client.putShareImage(SHARE, SECRET, 0, bytes),
      response: noContent(),
      method: "PUT",
      path: `/v1/shares/${SHARE}/images/0`,
      authorization: `Bearer ${SECRET}`,
      bytes,
      result: undefined,
    },
  ];

  for (const testCase of cases) {
    it(`${testCase.name} sends its request and reads the answer`, async () => {
      const { client, requests } = clientWith(() => testCase.response);

      expect(await testCase.call(client)).toEqual(testCase.result);

      expect(requests).toHaveLength(1);
      const [request] = requests;
      expect(request.method).toBe(testCase.method);
      expect(request.url.origin).toBe(SERVICE_URL);
      expect(request.url.pathname).toBe(testCase.path);
      expect(Object.fromEntries(request.url.searchParams)).toEqual(
        testCase.query ?? {},
      );
      expect(request.authorization).toBe(testCase.authorization);
      expect(request.cache).toBe("no-store");
      expect(request.json).toEqual(testCase.json);
      expect(request.bytes).toEqual(testCase.bytes);
      if (testCase.bytes !== undefined) {
        expect(request.contentType).toBe("application/octet-stream");
      }
      if (testCase.json !== undefined) {
        expect(request.contentType).toBe("application/json");
      }
    });
  }

  it.each([
    [404, "not_found", "NotFound"],
    [401, "unauthorized", "Unauthorized"],
  ])("maps a %i answer to deleteNotesRepo to %s", async (status, error, kind) => {
    const { client } = clientWith(() => jsonResponse(status, { error }));
    await expect(client.deleteNotesRepo(REPO, TOKEN)).rejects.toMatchObject({
      kind,
    });
  });

  it("returns a null file and a null oldest commit", async () => {
    const { client } = clientWith((request) =>
      jsonResponse(
        200,
        request.url.pathname.endsWith("/files")
          ? { file: null }
          : { commit: null },
      ),
    );
    expect(
      await client.getFile(REPO, TOKEN, { commit: COMMIT, path: "x" }),
    ).toBeNull();
    expect(
      await client.getOldestCommit(REPO, TOKEN, { from: COMMIT, path: "x" }),
    ).toBeNull();
  });
});

describe("stale results", () => {
  const stale = () => jsonResponse(409, { result: "stale" });

  it("createNotesRepo, createCommit and replaceHistory resolve stale on 409", async () => {
    const { client } = clientWith(stale);
    await expect(
      client.createNotesRepo(REPO, {
        publicParameters: "p",
        verifier: "v".repeat(64),
        message: "m",
        changes: [],
      }),
    ).resolves.toEqual({ kind: "stale" });
    await expect(
      client.createCommit(REPO, TOKEN, {
        parent: COMMIT,
        message: "m",
        changes: [],
      }),
    ).resolves.toEqual({ kind: "stale" });
    await expect(
      client.replaceHistory(REPO, TOKEN, { head: COMMIT, message: "m" }),
    ).resolves.toEqual({ kind: "stale" });
  });

  it("rejects a 409 without the stale result with Server", async () => {
    const { client } = clientWith(() => jsonResponse(409, { error: "x" }));
    await expect(
      client.replaceHistory(REPO, TOKEN, { head: COMMIT, message: "m" }),
    ).rejects.toMatchObject({ kind: "Server", status: 409 });
  });

  it("rejects a 409 for an operation without a stale result with Server", async () => {
    const { client } = clientWith(stale);
    await expect(client.getHead(REPO, TOKEN)).rejects.toMatchObject({
      kind: "Server",
    });
  });
});

describe("storageServiceErrorFor", () => {
  const cases: {
    readonly name: string;
    readonly response: () => Response;
    readonly kind: StorageError["kind"];
    readonly retryAfterMs?: number;
  }[] = [
    {
      name: "401 unauthorized",
      response: () => jsonResponse(401, { error: "unauthorized" }),
      kind: "Unauthorized",
    },
    {
      name: "403",
      response: () => jsonResponse(403, { error: "forbidden" }),
      kind: "Forbidden",
    },
    {
      name: "404 not_found",
      response: () => jsonResponse(404, { error: "not_found" }),
      kind: "NotFound",
    },
    {
      name: "413 too_large",
      response: () => jsonResponse(413, { error: "too_large" }),
      kind: "TooLarge",
    },
    {
      name: "507 storage_full",
      response: () => jsonResponse(507, { error: "storage_full" }),
      kind: "StorageFull",
    },
    {
      name: "400 bad_request",
      response: () => jsonResponse(400, { error: "bad_request" }),
      kind: "Server",
    },
    {
      name: "500 server_error",
      response: () => jsonResponse(500, { error: "server_error" }),
      kind: "Server",
    },
    {
      name: "an unknown status",
      response: () => jsonResponse(502, { error: "server_error" }),
      kind: "Server",
    },
    {
      name: "503 service_limit_reached with Retry-After",
      response: () =>
        jsonResponse(
          503,
          { error: "service_limit_reached" },
          { "Retry-After": "120" },
        ),
      kind: "ServiceLimitReached",
      retryAfterMs: 120_000,
    },
    {
      name: "503 service_limit_reached without Retry-After",
      response: () => jsonResponse(503, { error: "service_limit_reached" }),
      kind: "ServiceLimitReached",
      retryAfterMs: HOUR,
    },
    {
      name: "503 service_limit_reached with an invalid Retry-After",
      response: () =>
        jsonResponse(
          503,
          { error: "service_limit_reached" },
          { "Retry-After": "soon" },
        ),
      kind: "ServiceLimitReached",
      retryAfterMs: HOUR,
    },
    {
      name: "503 with another code",
      response: () => jsonResponse(503, { error: "server_error" }),
      kind: "Server",
    },
    {
      name: "a 503 HTML page without error 1027",
      response: () => htmlResponse(503, "<html>Service unavailable</html>"),
      kind: "Server",
    },
    {
      name: "a 429 HTML page",
      response: () => htmlResponse(429, "<html>Too many requests</html>"),
      kind: "ServiceLimitReached",
      retryAfterMs: HOUR,
    },
    {
      name: "a 429 with the service's JSON error shape",
      response: () => jsonResponse(429, { error: "bad_request" }),
      kind: "ServiceLimitReached",
      retryAfterMs: HOUR,
    },
    {
      name: "an error 1027 page with status 503",
      response: () => htmlResponse(503, ERROR_1027_PAGE),
      kind: "ServiceLimitReached",
      retryAfterMs: HOUR,
    },
    {
      name: "an error 1027 page with status 200",
      response: () => htmlResponse(200, ERROR_1027_PAGE),
      kind: "ServiceLimitReached",
      retryAfterMs: HOUR,
    },
    {
      name: "an error 1027 page with Retry-After",
      response: () =>
        new Response("error code: 1027", {
          status: 429,
          headers: { "Retry-After": "30" },
        }),
      kind: "ServiceLimitReached",
      retryAfterMs: 30_000,
    },
    {
      name: "a page with 1027 only inside a longer number",
      response: () => htmlResponse(503, "<html>ref 10270</html>"),
      kind: "Server",
    },
  ];

  for (const testCase of cases) {
    it(`maps ${testCase.name} to ${testCase.kind}`, async () => {
      const response = testCase.response();
      const error = storageServiceErrorFor(
        response,
        await response.text(),
        () => NOW,
      );
      expect(error).toBeInstanceOf(StorageError);
      expect(error.kind).toBe(testCase.kind);
      expect(error.status).toBe(response.status);
      if (testCase.retryAfterMs !== undefined) {
        expect(error.retryAfterMs).toBe(testCase.retryAfterMs);
      }
      expect(error.message).toBe(testCase.kind);
    });
  }
});

describe("client failures", () => {
  it("maps a rejected fetch to Network with the cause", async () => {
    const cause = new TypeError("Failed to fetch");
    const { client } = clientWith(() => {
      throw cause;
    });
    const error = await client.getHead(REPO, TOKEN).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "Network", cause });
  });

  it("maps an error 1027 page answered with status 200 to ServiceLimitReached", async () => {
    const { client } = clientWith(() => htmlResponse(200, ERROR_1027_PAGE));
    await expect(client.getHead(REPO, TOKEN)).rejects.toMatchObject({
      kind: "ServiceLimitReached",
      retryAfterMs: HOUR,
    });
  });

  it("maps an error 1027 page in place of blob bytes to ServiceLimitReached", async () => {
    const { client } = clientWith(() => htmlResponse(200, ERROR_1027_PAGE));
    await expect(client.getBlob(REPO, TOKEN, BLOB)).rejects.toMatchObject({
      kind: "ServiceLimitReached",
    });
  });

  it("rejects a success with an unparsable body with Server", async () => {
    const { client } = clientWith(() => new Response("not json"));
    await expect(client.getHead(REPO, TOKEN)).rejects.toMatchObject({
      kind: "Server",
    });
  });

  it("rejects a success with the wrong shape with Server", async () => {
    const { client } = clientWith(() =>
      jsonResponse(200, { entries: "x", nextCursor: null }),
    );
    await expect(
      client.getTree(REPO, TOKEN, { commit: COMMIT }),
    ).rejects.toMatchObject({ kind: "Server" });
  });
});

describe("tokenVerifier", () => {
  it("is the lowercase hex SHA-256 of the token", async () => {
    expect(await tokenVerifier("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

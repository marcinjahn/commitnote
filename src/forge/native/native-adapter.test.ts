import { describe, expect, it } from "vitest";
import { utf8Encode } from "../../crypto/base64";
import { REPO_CONFIG_PATH } from "../../format/v1";
import { gitBlobSha, gitBlobShaOfBytes } from "../git-blob-sha";
import { declaredCapabilities } from "../provider-capabilities";
import { appDataDeletion } from "../testing/capability-access";
import {
  ROOT_LISTING_LIMIT,
  type CommitFileChange,
  type ContentCreatingRequest,
  type StorageAdapter,
} from "../storage-adapter";
import {
  MAX_INLINE_CHANGES_BYTES,
  createNativeAdapter,
} from "./native-adapter";
import { NATIVE_CAPABILITIES } from "./native-capabilities";
import type { NotesRepoId } from "./notes-repo-id";
import { tokenVerifier } from "./storage-service-client";
import {
  jsonResponse,
  noContent,
  recordingFetch,
  type FakeResponder,
  type RecordedRequest,
} from "./testing/recording-fetch";

const REPO = "0123456789abcdefghjkmnpqrstv" as NotesRepoId;
const REPO_PATH = `/v1/notes-repos/${REPO}`;
const TOKEN = "auth-token-0123456789";
const HEAD = "a".repeat(64);
const NEXT_HEAD = "b".repeat(64);
const BLOB = "c".repeat(40);
const NOT_FOUND = () => jsonResponse(404, { error: "not_found" });

function adapterWith(respond: FakeResponder): {
  adapter: StorageAdapter;
  requests: readonly RecordedRequest[];
  reported: readonly ContentCreatingRequest["operation"][];
} {
  const recording = recordingFetch(respond);
  const reported: ContentCreatingRequest["operation"][] = [];
  const adapter = createNativeAdapter(
    { provider: "native", notesRepoId: REPO },
    {
      serviceUrl: "http://127.0.0.1:4174",
      accessToken: TOKEN,
      fetch: recording.fetch,
      onContentCreatingRequest: ({ operation }) => reported.push(operation),
    },
  );
  return { adapter, requests: recording.requests, reported };
}

function route(request: RecordedRequest): string {
  return `${request.method} ${request.url.pathname.slice(REPO_PATH.length)}`;
}

function treePages(
  pages: readonly (readonly string[])[],
): (request: RecordedRequest) => Response {
  return (request) => {
    const cursor = request.url.searchParams.get("cursor");
    const index = cursor === null ? 0 : Number(cursor);
    return jsonResponse(200, {
      entries: pages[index].map((path) => ({ path, blobSha: BLOB })),
      nextCursor: index + 1 < pages.length ? String(index + 1) : null,
    });
  };
}

function committingService(): FakeResponder {
  return (request) =>
    route(request) === "POST /commits"
      ? jsonResponse(200, { result: "ok", head: NEXT_HEAD })
      : noContent();
}

describe("inspect", () => {
  it("reports an empty notes repo when the service does not know it", async () => {
    const { adapter } = adapterWith(NOT_FOUND);
    expect(await adapter.inspect()).toEqual({ kind: "empty", canWrite: true });
  });

  it("returns the head and the repo config text", async () => {
    const { adapter, requests } = adapterWith((request) =>
      route(request) === "GET /head"
        ? jsonResponse(200, { head: HEAD })
        : jsonResponse(200, { file: { blobSha: BLOB, text: "{}" } }),
    );

    expect(await adapter.inspect()).toEqual({
      kind: "populated",
      canWrite: true,
      main: { head: HEAD, repoConfigText: "{}", rootEntries: null },
    });
    expect(Object.fromEntries(requests[1].url.searchParams)).toEqual({
      commit: HEAD,
      path: REPO_CONFIG_PATH,
    });
  });

  it("lists root entries over tree pages until there are enough", async () => {
    const names = Array.from(
      { length: ROOT_LISTING_LIMIT + 5 },
      (_, index) => `n${String(index).padStart(2, "0")}`,
    );
    const pages = [
      ["d/x", "d/y/z", ...names.slice(0, 9)],
      names.slice(9, 18),
      names.slice(18),
      ["never-read"],
    ];
    const tree = treePages(pages);
    const { adapter, requests } = adapterWith((request) => {
      switch (route(request)) {
        case "GET /head":
          return jsonResponse(200, { head: HEAD });
        case "GET /files":
          return jsonResponse(200, { file: null });
        default:
          return tree(request);
      }
    });

    const inspection = await adapter.inspect();

    expect(inspection).toEqual({
      kind: "populated",
      canWrite: true,
      main: {
        head: HEAD,
        repoConfigText: null,
        rootEntries: [
          { name: "d", type: "tree" },
          ...names.map((name) => ({ name, type: "blob" })),
        ],
      },
    });
    expect(requests.filter((r) => route(r) === "GET /tree")).toHaveLength(3);
  });
});

describe("initialize", () => {
  it("creates the notes repo with the repo config and the token's verifier", async () => {
    const { adapter, requests, reported } = adapterWith(() =>
      jsonResponse(201, { result: "ok", head: HEAD }),
    );

    expect(await adapter.initialize('{"v":1}', "init")).toEqual({
      kind: "ok",
      head: HEAD,
    });

    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("POST");
    expect(requests[0].url.pathname).toBe(REPO_PATH);
    expect(requests[0].authorization).toBeNull();
    expect(requests[0].json).toEqual({
      publicParameters: '{"v":1}',
      verifier: await tokenVerifier(TOKEN),
      message: "init",
      changes: [
        {
          kind: "put-text",
          path: REPO_CONFIG_PATH,
          blobSha: await gitBlobSha('{"v":1}'),
          text: '{"v":1}',
        },
      ],
    });
    expect(reported).toEqual(["initialize"]);
  });

  it("is stale when the notes repo exists", async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse(409, { result: "stale" }),
    );
    expect(await adapter.initialize("{}", "init")).toEqual({ kind: "stale" });
  });
});

describe("listTree", () => {
  it("returns files of every page with synthesised directories, sorted by path", async () => {
    const { adapter, requests } = adapterWith(
      treePages([
        ["a/b/c.md", "a/d.md"],
        ["e.md", "f/g.md"],
      ]),
    );

    expect(await adapter.listTree(HEAD)).toEqual([
      { path: "a", type: "tree", sha: "" },
      { path: "a/b", type: "tree", sha: "" },
      { path: "a/b/c.md", type: "blob", sha: BLOB },
      { path: "a/d.md", type: "blob", sha: BLOB },
      { path: "e.md", type: "blob", sha: BLOB },
      { path: "f", type: "tree", sha: "" },
      { path: "f/g.md", type: "blob", sha: BLOB },
    ]);
    expect(requests.map((r) => r.url.searchParams.get("cursor"))).toEqual([
      null,
      "1",
    ]);
    expect(requests[0].url.searchParams.get("commit")).toBe(HEAD);
  });

  it("rejects a malformed commit id with NotFound without a request", async () => {
    const { adapter, requests } = adapterWith(NOT_FOUND);
    await expect(adapter.listTree("A".repeat(64))).rejects.toMatchObject({
      kind: "NotFound",
    });
    expect(requests).toHaveLength(0);
  });
});

describe("readBlob", () => {
  it("decodes the blob as UTF-8 and serves it from memory afterwards", async () => {
    const { adapter, requests } = adapterWith(
      () => new Response("zażółć"),
    );

    expect(await adapter.readBlob(BLOB)).toBe("zażółć");
    expect(await adapter.readBlob(BLOB)).toBe("zażółć");
    expect(requests).toHaveLength(1);
    expect(requests[0].url.pathname).toBe(`${REPO_PATH}/blobs/${BLOB}`);
  });

  it("returns the raw bytes", async () => {
    const bytes = new Uint8Array([0, 200, 255]);
    const { adapter } = adapterWith(() => new Response(bytes));
    expect(await adapter.readBlobBytes(BLOB)).toEqual(bytes);
  });

  it("rejects a malformed blob sha with NotFound without a request", async () => {
    const { adapter, requests } = adapterWith(NOT_FOUND);
    await expect(adapter.readBlob("unknown-sha")).rejects.toMatchObject({
      kind: "NotFound",
    });
    await expect(adapter.readBlobBytes("C".repeat(40))).rejects.toMatchObject({
      kind: "NotFound",
    });
    expect(requests).toHaveLength(0);
  });
});

describe("commit", () => {
  it("sends the changes in request order, uploading bytes first", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const changes: CommitFileChange[] = [
      { kind: "upsert-text", path: "a.md", text: "a" },
      { kind: "upsert-bytes", path: "img.bin", bytes },
      { kind: "upsert-blob", path: "moved.md", blobSha: BLOB },
      { kind: "delete", path: "old.md" },
    ];
    const { adapter, requests, reported } = adapterWith(committingService());

    expect(
      await adapter.commit({ parent: HEAD, changes, message: "save" }),
    ).toEqual({ kind: "ok", head: NEXT_HEAD });

    const bytesSha = await gitBlobShaOfBytes(bytes);
    expect(requests.map(route)).toEqual([
      `PUT /blobs/${bytesSha}`,
      "POST /commits",
    ]);
    expect(requests[0].bytes).toEqual(bytes);
    expect(requests[1].json).toEqual({
      parent: HEAD,
      message: "save",
      changes: [
        {
          kind: "put-text",
          path: "a.md",
          blobSha: await gitBlobSha("a"),
          text: "a",
        },
        { kind: "put", path: "img.bin", blobSha: bytesSha },
        { kind: "put", path: "moved.md", blobSha: BLOB },
        { kind: "delete", path: "old.md" },
      ],
    });
    expect(reported).toEqual(["createBlob", "createCommit"]);
    expect(adapter.commitCost(changes)).toBe(reported.length);
  });

  it("is stale on 409", async () => {
    const { adapter } = adapterWith(() =>
      jsonResponse(409, { result: "stale" }),
    );
    expect(
      await adapter.commit({ parent: HEAD, changes: [], message: "save" }),
    ).toEqual({ kind: "stale" });
  });

  it("marks a failed upload as leaving main unchanged and sends no commit", async () => {
    const { adapter, requests } = adapterWith(() =>
      jsonResponse(507, { error: "storage_full" }),
    );
    await expect(
      adapter.commit({
        parent: HEAD,
        changes: [
          { kind: "upsert-bytes", path: "x", bytes: new Uint8Array(1) },
        ],
        message: "save",
      }),
    ).rejects.toMatchObject({ kind: "StorageFull", mainUnchanged: true });
    expect(requests.map(route)).not.toContain("POST /commits");
  });

  describe("body budget", () => {
    const sha = "0".repeat(40);
    // ASCII text of this length makes `[<change>]` exactly the budget.
    function textFillingBudget(path: string): string {
      const overhead = JSON.stringify([
        { kind: "put-text", path, blobSha: sha, text: "" },
      ]).length;
      return "x".repeat(MAX_INLINE_CHANGES_BYTES - overhead);
    }

    it("keeps text inline while the changes fit the budget exactly", async () => {
      const changes: CommitFileChange[] = [
        {
          kind: "upsert-text",
          path: "big.md",
          text: textFillingBudget("big.md"),
        },
      ];
      const { adapter, requests, reported } = adapterWith(committingService());

      await adapter.commit({ parent: HEAD, changes, message: "save" });

      expect(requests.map(route)).toEqual(["POST /commits"]);
      const sent = (requests[0].json as { changes: unknown[] }).changes;
      expect(utf8Encode(JSON.stringify(sent)).byteLength).toBe(
        MAX_INLINE_CHANGES_BYTES,
      );
      expect(adapter.commitCost(changes)).toBe(reported.length);
      expect(reported).toEqual(["createCommit"]);
    });

    it("uploads text that would take the changes over the budget, before the commit", async () => {
      const small = "small";
      // One byte over the budget even as the only change.
      const big = `${textFillingBudget("big.md")}y`;
      const changes: CommitFileChange[] = [
        { kind: "upsert-text", path: "a.md", text: small },
        { kind: "upsert-text", path: "big.md", text: big },
        { kind: "delete", path: "gone.md" },
      ];
      const { adapter, requests, reported } = adapterWith(committingService());

      await adapter.commit({ parent: HEAD, changes, message: "save" });

      const bigSha = await gitBlobSha(big);
      expect(requests.map(route)).toEqual([
        `PUT /blobs/${bigSha}`,
        "POST /commits",
      ]);
      expect(requests[0].bytes).toEqual(utf8Encode(big));
      expect((requests[1].json as { changes: unknown[] }).changes).toEqual([
        {
          kind: "put-text",
          path: "a.md",
          blobSha: await gitBlobSha(small),
          text: small,
        },
        { kind: "put", path: "big.md", blobSha: bigSha },
        { kind: "delete", path: "gone.md" },
      ]);
      expect(reported).toEqual(["createBlob", "createCommit"]);
      expect(adapter.commitCost(changes)).toBe(reported.length);
    });
  });

  describe("credentials", () => {
    const NEW_TOKEN = "new-auth-token-0123456789";

    it("sends the new public parameters and verifier, then uses the new token", async () => {
      const { adapter, requests } = adapterWith((request) =>
        route(request) === "GET /head"
          ? jsonResponse(200, { head: NEXT_HEAD })
          : jsonResponse(200, { result: "ok", head: NEXT_HEAD }),
      );

      await adapter.commit({
        parent: HEAD,
        changes: [],
        message: "rekey",
        credentials: { publicParameters: "new-params", authToken: NEW_TOKEN },
      });
      await adapter.getHead();

      expect(requests[0].authorization).toBe(`Bearer ${TOKEN}`);
      expect(requests[0].json).toEqual({
        parent: HEAD,
        message: "rekey",
        changes: [],
        publicParameters: "new-params",
        verifier: await tokenVerifier(NEW_TOKEN),
      });
      expect(requests[1].authorization).toBe(`Bearer ${NEW_TOKEN}`);
    });

    it("keeps the old token when the commit is stale", async () => {
      const { adapter, requests } = adapterWith((request) =>
        route(request) === "GET /head"
          ? jsonResponse(200, { head: NEXT_HEAD })
          : jsonResponse(409, { result: "stale" }),
      );

      await adapter.commit({
        parent: HEAD,
        changes: [],
        message: "rekey",
        credentials: { publicParameters: "new-params", authToken: NEW_TOKEN },
      });
      await adapter.getHead();

      expect(requests[1].authorization).toBe(`Bearer ${TOKEN}`);
    });

    // The service applied the commit, revoking the old token, but its
    // response never arrived.
    function lostCommitService(): FakeResponder {
      let applied = false;
      return (request) => {
        if (route(request) === "POST /commits") {
          applied = true;
          throw new TypeError("connection reset");
        }
        const current = applied ? NEW_TOKEN : TOKEN;
        return request.authorization === `Bearer ${current}`
          ? jsonResponse(200, { head: NEXT_HEAD })
          : jsonResponse(401, { error: "unauthorized" });
      };
    }

    it("switches to the new token once the old one is rejected after a lost response", async () => {
      const { adapter, requests } = adapterWith(lostCommitService());

      await expect(
        adapter.commit({
          parent: HEAD,
          changes: [],
          message: "rekey",
          credentials: { publicParameters: "new-params", authToken: NEW_TOKEN },
        }),
      ).rejects.toMatchObject({ kind: "Network" });
      expect(await adapter.getHead()).toBe(NEXT_HEAD);
      expect(await adapter.getHead()).toBe(NEXT_HEAD);

      expect(requests.slice(1).map((request) => request.authorization)).toEqual(
        [`Bearer ${TOKEN}`, `Bearer ${NEW_TOKEN}`, `Bearer ${NEW_TOKEN}`],
      );
    });

    it("keeps the old token while it is accepted after a lost response", async () => {
      const { adapter, requests } = adapterWith((request) => {
        if (route(request) === "POST /commits") {
          throw new TypeError("connection reset");
        }
        return request.authorization === `Bearer ${TOKEN}`
          ? jsonResponse(200, { head: HEAD })
          : jsonResponse(401, { error: "unauthorized" });
      });

      await expect(
        adapter.commit({
          parent: HEAD,
          changes: [],
          message: "rekey",
          credentials: { publicParameters: "new-params", authToken: NEW_TOKEN },
        }),
      ).rejects.toMatchObject({ kind: "Network" });
      expect(await adapter.getHead()).toBe(HEAD);

      expect(requests[1].authorization).toBe(`Bearer ${TOKEN}`);
      expect(requests).toHaveLength(2);
    });
  });
});

describe("history", () => {
  function commitsFrom(first: number, count: number) {
    return Array.from({ length: count }, (_, index) => ({
      id: String(first + index).padStart(64, "0"),
      parents: [],
      message: `m${first + index}`,
      committedAt: 1_000 + first + index,
    }));
  }

  it("lists commits over pages of at most 100 until the limit", async () => {
    const { adapter, requests } = adapterWith((request) => {
      const cursor = Number(request.url.searchParams.get("cursor") ?? "0");
      const limit = Number(request.url.searchParams.get("limit"));
      return jsonResponse(200, {
        commits: commitsFrom(cursor, limit),
        nextCursor: String(cursor + limit),
      });
    });

    const commits = await adapter.listCommits({
      from: HEAD,
      path: "dir/n.md",
      limit: 150,
    });

    expect(commits).toHaveLength(150);
    expect(commits[149]).toEqual({
      sha: String(149).padStart(64, "0"),
      parents: [],
      message: "m149",
      committedAt: 1_149,
    });
    expect(requests.map((r) => Object.fromEntries(r.url.searchParams))).toEqual(
      [
        { from: HEAD, path: "dir/n.md", limit: "100" },
        { from: HEAD, path: "dir/n.md", cursor: "100", limit: "50" },
      ],
    );
  });

  it("stops at the last page", async () => {
    const { adapter, requests } = adapterWith(() =>
      jsonResponse(200, { commits: commitsFrom(0, 2), nextCursor: null }),
    );
    expect(
      await adapter.listCommits({ from: HEAD, path: "n.md", limit: 10 }),
    ).toHaveLength(2);
    expect(requests).toHaveLength(1);
  });

  it("finds the oldest commit", async () => {
    const [commit] = commitsFrom(7, 1);
    const { adapter, requests } = adapterWith(() =>
      jsonResponse(200, { commit }),
    );
    expect(
      await adapter.findOldestCommit({ from: HEAD, path: "n.md" }),
    ).toEqual({
      sha: commit.id,
      parents: [],
      message: commit.message,
      committedAt: commit.committedAt,
    });
    expect(route(requests[0])).toBe("GET /commits/oldest");
  });

  it("reads a file at a commit, or null", async () => {
    const { adapter } = adapterWith((request) =>
      jsonResponse(200, {
        file:
          request.url.searchParams.get("path") === "a.md"
            ? { blobSha: BLOB, text: "t" }
            : null,
      }),
    );
    expect(await adapter.readFileAt(HEAD, "a.md")).toEqual({
      blobSha: BLOB,
      text: "t",
    });
    expect(await adapter.readFileAt(HEAD, "b.md")).toBeNull();
  });
});

describe("capabilities", () => {
  it("agree with the Native storage declaration", () => {
    const { adapter } = adapterWith(NOT_FOUND);
    expect(declaredCapabilities(adapter.capabilities)).toEqual(
      NATIVE_CAPABILITIES,
    );
  });

  it("replace the history, reporting one commit, or resolve stale", async () => {
    let answer = jsonResponse(200, { result: "ok", head: NEXT_HEAD });
    const { adapter, requests, reported } = adapterWith(() => answer);
    const { historyRemoval } = adapter.capabilities;
    if (!historyRemoval.supported) throw new Error("expected history removal");

    expect(
      await historyRemoval.replaceHistory({ head: HEAD, message: "squash" }),
    ).toEqual({ kind: "ok", head: NEXT_HEAD });
    expect(route(requests[0])).toBe("POST /replace-history");
    expect(requests[0].json).toEqual({ head: HEAD, message: "squash" });
    expect(reported).toEqual(["createCommit"]);

    answer = jsonResponse(409, { result: "stale" });
    expect(
      await historyRemoval.replaceHistory({ head: HEAD, message: "squash" }),
    ).toEqual({ kind: "stale" });
  });

  it("upload a blob and resolve to its git blob sha", async () => {
    const bytes = new Uint8Array([9, 8, 7]);
    const { adapter, requests, reported } = adapterWith(noContent);
    const { blobPreUpload } = adapter.capabilities;
    if (!blobPreUpload.supported) throw new Error("expected blob pre-upload");

    const sha = await blobPreUpload.createBlob(bytes);

    expect(sha).toBe(await gitBlobShaOfBytes(bytes));
    expect(route(requests[0])).toBe(`PUT /blobs/${sha}`);
    expect(requests[0].bytes).toEqual(bytes);
    expect(reported).toEqual(["createBlob"]);
  });
});

describe("data deletion", () => {
  it("deletes the notes repo with the auth token, reporting one request", async () => {
    const { adapter, requests, reported } = adapterWith(noContent);

    await appDataDeletion(adapter).deleteNotesRepo();

    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("DELETE");
    expect(requests[0].url.pathname).toBe(REPO_PATH);
    expect(requests[0].authorization).toBe(`Bearer ${TOKEN}`);
    expect(reported).toEqual(["deleteNotesRepo"]);
  });

  it("rejects the delete with the typed error", async () => {
    const { adapter } = adapterWith(NOT_FOUND);
    await expect(
      appDataDeletion(adapter).deleteNotesRepo(),
    ).rejects.toMatchObject({ kind: "NotFound" });
  });

  it("deletes with the unconfirmed token once the old one is rejected after a lost response", async () => {
    const NEW_TOKEN = "new-auth-token-0123456789";
    let applied = false;
    const { adapter, requests } = adapterWith((request) => {
      if (route(request) === "POST /commits") {
        applied = true;
        throw new TypeError("connection reset");
      }
      return request.authorization === `Bearer ${applied ? NEW_TOKEN : TOKEN}`
        ? noContent()
        : jsonResponse(401, { error: "unauthorized" });
    });
    await expect(
      adapter.commit({
        parent: HEAD,
        changes: [],
        message: "rekey",
        credentials: { publicParameters: "new-params", authToken: NEW_TOKEN },
      }),
    ).rejects.toMatchObject({ kind: "Network" });

    await appDataDeletion(adapter).deleteNotesRepo();

    expect(requests.slice(1).map((request) => request.authorization)).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${NEW_TOKEN}`,
    ]);
  });

  it("reads whether the notes repo exists without credentials", async () => {
    const { adapter, requests } = adapterWith(() =>
      jsonResponse(200, { publicParameters: "pp" }),
    );
    expect(await appDataDeletion(adapter).notesRepoExists()).toBe(true);
    expect(route(requests[0])).toBe("GET /public-parameters");
    expect(requests[0].authorization).toBeNull();

    const gone = adapterWith(NOT_FOUND);
    expect(await appDataDeletion(gone.adapter).notesRepoExists()).toBe(false);
  });

  it("rethrows any other failure of the existence read", async () => {
    const { adapter } = adapterWith(() => jsonResponse(500, { error: "x" }));
    await expect(appDataDeletion(adapter).notesRepoExists()).rejects.toMatchObject(
      { kind: "Server" },
    );
  });
});

describe("shareHost", () => {
  it("creates a share with the current auth token, also after a passphrase change", async () => {
    const { adapter, requests } = adapterWith((request) =>
      route(request) === "POST /commits"
        ? jsonResponse(200, { result: "ok", head: NEXT_HEAD })
        : jsonResponse(201, { shareId: "f".repeat(64) }),
    );
    await adapter.commit({
      parent: HEAD,
      message: "m",
      changes: [],
      credentials: { publicParameters: "pp", authToken: "next-auth-token-012" },
    });

    await adapter.shareHost.create({ envelope: "e", images: [] });

    const share = requests.at(-1);
    expect(share?.url.pathname).toBe("/v1/shares");
    expect(share?.authorization).toBe("Bearer next-auth-token-012");
  });
});

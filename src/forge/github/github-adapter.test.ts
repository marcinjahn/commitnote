import { describe, expect, it, vi } from "vitest";
import { MAIN_BRANCH, REPO_CONFIG_PATH } from "../../format/v1";
import { isStorageError } from "../errors";
import type {
  CommitFileChange,
  ContentCreatingRequest,
} from "../storage-adapter";
import { gitBlobShaOfBytes } from "../git-blob-sha";
import { commitFiles } from "../fake/in-memory-git-repo";
import {
  createGitHubAdapter,
  MAX_TREE_REQUEST_BYTES,
  MAX_TREE_REQUEST_ENTRIES,
  type GitHubAdapterOptions,
} from "./github-adapter";
import { supportedCapability } from "../testing/capability-access";
import { MockGitHubRepo } from "./testing/mock-github-server";
import { useMswServer } from "../fake/msw-test-server";

const OWNER = "acme";
const REPO = "notes";
const TOKEN = "s3cr3t-token";

const getServer = useMswServer();

function useMock(
  options?: Partial<{ canWrite: boolean; defaultBranch: string }>,
): MockGitHubRepo {
  const mock = new MockGitHubRepo({
    owner: OWNER,
    repo: REPO,
    token: TOKEN,
    ...options,
  });
  getServer().use(...mock.handlers());
  return mock;
}

function makeAdapter(options?: Partial<GitHubAdapterOptions>): {
  adapter: ReturnType<typeof createGitHubAdapter>;
  reports: ContentCreatingRequest[];
} {
  const reports: ContentCreatingRequest[] = [];
  const adapter = createGitHubAdapter(
    { owner: OWNER, repo: REPO },
    {
      accessToken: TOKEN,
      onContentCreatingRequest: (request) => reports.push(request),
      ...options,
    },
  );
  return { adapter, reports };
}

interface TreeRequestBody {
  readonly base_tree: string;
  readonly tree: readonly { readonly path: string }[];
}

function captureTreeRequests(): {
  fetch: typeof fetch;
  treeBodies: TreeRequestBody[];
  treeShas: string[];
} {
  const treeBodies: TreeRequestBody[] = [];
  const treeShas: string[] = [];
  const capturingFetch: typeof fetch = async (input, init) => {
    const isTreePost =
      init?.method === "POST" && String(input).endsWith("/git/trees");
    if (isTreePost) {
      treeBodies.push(JSON.parse(String(init.body)) as TreeRequestBody);
    }
    const response = await fetch(input, init);
    if (isTreePost) {
      treeShas.push(((await response.clone().json()) as { sha: string }).sha);
    }
    return response;
  };
  return { fetch: capturingFetch, treeBodies, treeShas };
}

async function seedConfig(mock: MockGitHubRepo): Promise<string> {
  return commitFiles(mock.git, {
    parent: null,
    files: { [REPO_CONFIG_PATH]: "{}" },
    message: "init",
    branch: MAIN_BRANCH,
  });
}

describe("GitHubAdapter", () => {
  it("inspect reports empty via the 409 empty-repository response", async () => {
    useMock();
    const { adapter } = makeAdapter();
    expect(await adapter.inspect()).toEqual({ kind: "empty", canWrite: true });
  });

  it("creates the main ref via POST when the default branch differs", async () => {
    const mock = useMock({ defaultBranch: "master" });
    const { adapter, reports } = makeAdapter();

    const result = await adapter.initialize("{}", "init");
    expect(result.kind).toBe("ok");
    const head = result.kind === "ok" ? result.head : "";

    expect(reports.map((report) => report.operation)).toEqual([
      "initialize",
      "createRef",
    ]);
    expect(mock.requests).toContainEqual({
      method: "POST",
      path: `/repos/${OWNER}/${REPO}/git/refs`,
    });
    expect(mock.git.getRef(MAIN_BRANCH)).toBe(head);
    expect(mock.git.getRef("master")).toBe(head);
  });

  it("reports createTree, createCommit, updateRef in order", async () => {
    const mock = useMock();
    const parent = await commitFiles(mock.git, {
      parent: null,
      files: { [REPO_CONFIG_PATH]: "{}", "old.md": "move me" },
      message: "init",
      branch: MAIN_BRANCH,
    });
    const { adapter, reports } = makeAdapter();
    const oldEntry = (await adapter.listTree(parent)).find(
      (entry) => entry.path === "old.md",
    );

    await adapter.commit({
      parent,
      changes: [
        { kind: "upsert-text", path: "a.md", text: "one" },
        { kind: "upsert-text", path: "b.md", text: "two" },
        { kind: "upsert-blob", path: "c.md", blobSha: oldEntry?.sha ?? "" },
        { kind: "delete", path: "old.md" },
      ],
      message: "save",
    });

    expect(reports.map((report) => report.operation)).toEqual([
      "createTree",
      "createCommit",
      "updateRef",
    ]);
  });

  it("sends new text inline in the tree request, including an empty .keep, without creating blobs", async () => {
    const mock = useMock();
    const parent = await seedConfig(mock);
    const { fetch: capturingFetch, treeBodies } = captureTreeRequests();
    const { adapter } = makeAdapter({ fetch: capturingFetch });

    const result = await adapter.commit({
      parent,
      changes: [
        { kind: "upsert-text", path: "note.md", text: "héllo" },
        { kind: "upsert-text", path: "dir/.keep", text: "" },
      ],
      message: "save",
    });

    expect(result.kind).toBe("ok");
    expect(treeBodies).toHaveLength(1);
    expect(treeBodies[0].tree).toEqual([
      { path: "note.md", mode: "100644", type: "blob", content: "héllo" },
      { path: "dir/.keep", mode: "100644", type: "blob", content: "" },
    ]);
    expect(
      mock.requests.some(
        (request) =>
          request.method === "POST" && request.path.endsWith("/git/blobs"),
      ),
    ).toBe(false);
  });

  it("creates a blob for each bytes change before the first tree request and references its sha", async () => {
    const mock = useMock();
    const parent = await seedConfig(mock);
    const { fetch: capturingFetch, treeBodies } = captureTreeRequests();
    const { adapter, reports } = makeAdapter({ fetch: capturingFetch });
    const bytes = new Uint8Array([0, 255, 1, 128, 10]);

    const result = await adapter.commit({
      parent,
      changes: [
        { kind: "upsert-text", path: "note.md", text: "hi" },
        { kind: "upsert-bytes", path: "img/a.bin", bytes },
      ],
      message: "save",
    });

    expect(result.kind).toBe("ok");
    const writes = mock.requests
      .filter((request) => request.method === "POST")
      .map((request) => request.path.slice(`/repos/${OWNER}/${REPO}`.length));
    expect(writes.slice(0, 2)).toEqual(["/git/blobs", "/git/trees"]);
    expect(reports.map((report) => report.operation)).toEqual([
      "createBlob",
      "createTree",
      "createCommit",
      "updateRef",
    ]);
    const sha = await gitBlobShaOfBytes(bytes);
    expect(treeBodies[0].tree).toContainEqual({
      path: "img/a.bin",
      mode: "100644",
      type: "blob",
      sha,
    });
    expect(await adapter.readBlobBytes(sha)).toEqual(bytes);
  });

  it("createBlob posts base64 content to /git/blobs and resolves to the returned sha without moving main", async () => {
    const mock = useMock();
    const parent = await seedConfig(mock);
    const bodies: unknown[] = [];
    const capturingFetch: typeof fetch = async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/git/blobs")) {
        bodies.push(JSON.parse(String(init.body)));
      }
      return fetch(input, init);
    };
    const { adapter, reports } = makeAdapter({ fetch: capturingFetch });
    const bytes = new Uint8Array([0, 255, 1, 128, 10]);

    const sha = await supportedCapability(adapter, "blobPreUpload").createBlob(bytes);

    expect(bodies).toEqual([{ content: "AP8BgAo=", encoding: "base64" }]);
    expect(sha).toBe(await gitBlobShaOfBytes(bytes));
    expect(mock.git.getBlobBytes(sha)).toEqual(bytes);
    expect(reports.map((report) => report.operation)).toEqual(["createBlob"]);
    expect(mock.git.getRef(MAIN_BRANCH)).toBe(parent);
  });

  it("splits a large change set into chained tree requests that end in one commit", async () => {
    const mock = useMock();
    const parent = await seedConfig(mock);
    const parentTree = mock.git.getCommit(parent)?.tree;
    const {
      fetch: capturingFetch,
      treeBodies,
      treeShas,
    } = captureTreeRequests();
    const { adapter, reports } = makeAdapter({ fetch: capturingFetch });
    const text = "x".repeat(Math.ceil(MAX_TREE_REQUEST_BYTES / 3));
    const changes: CommitFileChange[] = [
      ...Array.from({ length: 4 }, (_, index) => ({
        kind: "upsert-text" as const,
        path: `big-${index}.md`,
        text,
      })),
      ...Array.from({ length: MAX_TREE_REQUEST_ENTRIES + 1 }, (_, index) => ({
        kind: "upsert-text" as const,
        path: `small/${index}.md`,
        text: `small ${index}`,
      })),
    ];

    const result = await adapter.commit({ parent, changes, message: "bulk" });

    expect(result.kind).toBe("ok");
    const head = result.kind === "ok" ? result.head : "";
    expect(treeBodies.length).toBeGreaterThan(2);
    expect(treeBodies.length + 2).toBe(adapter.commitCost(changes));
    expect(reports).toHaveLength(adapter.commitCost(changes));
    expect(treeBodies.map((body) => body.base_tree)).toEqual([
      parentTree,
      ...treeShas.slice(0, -1),
    ]);
    for (const body of treeBodies) {
      expect(body.tree.length).toBeLessThanOrEqual(MAX_TREE_REQUEST_ENTRIES);
      expect(
        new TextEncoder().encode(JSON.stringify(body.tree)).byteLength,
      ).toBeLessThanOrEqual(MAX_TREE_REQUEST_BYTES + 1_000);
    }
    expect(
      treeBodies.flatMap((body) => body.tree.map((entry) => entry.path)),
    ).toEqual(changes.map((change) => change.path));

    const commit = mock.git.getCommit(head);
    expect(commit?.parent).toBe(parent);
    expect(commit?.tree).toBe(treeShas[treeShas.length - 1]);
    const paths = (await adapter.listTree(head)).map((entry) => entry.path);
    for (const change of changes) {
      expect(paths).toContain(change.path);
    }
  });

  it("returns stale when the update-ref PATCH rejects a non-fast-forward push", async () => {
    const mock = useMock();
    const parent = await seedConfig(mock);
    // Advances main to a sibling of `parent`, so the adapter's own commit
    // (also parented on `parent`) cannot fast-forward it.
    await commitFiles(mock.git, {
      parent,
      files: { "other.md": "other" },
      message: "advance",
      branch: MAIN_BRANCH,
    });

    const { adapter } = makeAdapter();
    const result = await adapter.commit({
      parent,
      changes: [{ kind: "upsert-text", path: "note.md", text: "mine" }],
      message: "save",
    });
    expect(result).toEqual({ kind: "stale" });
  });

  describe("ref update outcome", () => {
    const PATCH_REF = {
      method: "PATCH",
      pathPattern: /\/git\/refs\/heads\/main$/,
    };
    const POST_COMMIT = { method: "POST", pathPattern: /\/git\/commits$/ };
    const request = (parent: string) => ({
      parent,
      changes: [
        { kind: "upsert-text", path: "note.md", text: "mine" },
      ] as CommitFileChange[],
      message: "save",
    });

    it("reports a ref update whose response was lost but which applied", async () => {
      const mock = useMock();
      const parent = await seedConfig(mock);
      mock.dropNextResponse(PATCH_REF);

      const result = await makeAdapter().adapter.commit(request(parent));

      expect(result).toEqual({
        kind: "ok",
        head: mock.git.getRef(MAIN_BRANCH),
      });
      expect(mock.git.getRef(MAIN_BRANCH)).not.toBe(parent);
    });

    it("marks a lost ref update that did not apply as leaving main unchanged", async () => {
      const mock = useMock();
      const parent = await seedConfig(mock);
      mock.failNext(PATCH_REF, { network: true });

      await expect(
        makeAdapter().adapter.commit(request(parent)),
      ).rejects.toMatchObject({ kind: "Network", mainUnchanged: true });
      expect(mock.git.getRef(MAIN_BRANCH)).toBe(parent);
    });

    it("marks failures before the ref update as leaving main unchanged", async () => {
      const mock = useMock();
      const parent = await seedConfig(mock);
      mock.failNext(POST_COMMIT, { network: true });

      await expect(
        makeAdapter().adapter.commit(request(parent)),
      ).rejects.toMatchObject({ kind: "Network", mainUnchanged: true });
    });
  });

  describe("replaceHistory", () => {
    async function seedTwoCommits(mock: MockGitHubRepo) {
      const first = await seedConfig(mock);
      const head = await commitFiles(mock.git, {
        parent: first,
        files: { "note.md": "kept" },
        message: "save",
        branch: MAIN_BRANCH,
      });
      return head;
    }

    it("points main at a parentless commit with the head's tree", async () => {
      const mock = useMock();
      const head = await seedTwoCommits(mock);
      const { adapter, reports } = makeAdapter();

      const result = await supportedCapability(adapter, "historyRemoval").replaceHistory({
        head,
        message: "replace",
      });

      const newHead = mock.git.getRef(MAIN_BRANCH)!;
      expect(result).toEqual({ kind: "ok", head: newHead });
      const commit = mock.git.getCommit(newHead)!;
      expect(commit.parent).toBeNull();
      expect(commit.message).toBe("replace");
      expect(commit.tree).toBe(mock.git.getCommit(head)!.tree);
      expect(reports.map((report) => report.operation)).toEqual([
        "createCommit",
        "updateRef",
      ]);
    });

    it("returns stale and leaves main alone when main moved on", async () => {
      const mock = useMock();
      const head = await seedTwoCommits(mock);
      const moved = await commitFiles(mock.git, {
        parent: head,
        files: { "other.md": "other" },
        message: "advance",
        branch: MAIN_BRANCH,
      });

      const result = await supportedCapability(
        makeAdapter().adapter,
        "historyRemoval",
      ).replaceHistory({
        head,
        message: "replace",
      });

      expect(result).toEqual({ kind: "stale" });
      expect(mock.git.getRef(MAIN_BRANCH)).toBe(moved);
    });

    it("reports a forced ref update whose response was lost but which applied", async () => {
      const mock = useMock();
      const head = await seedTwoCommits(mock);
      mock.dropNextResponse({
        method: "PATCH",
        pathPattern: /\/git\/refs\/heads\/main$/,
      });

      const result = await supportedCapability(
        makeAdapter().adapter,
        "historyRemoval",
      ).replaceHistory({
        head,
        message: "replace",
      });

      const newHead = mock.git.getRef(MAIN_BRANCH)!;
      expect(result).toEqual({ kind: "ok", head: newHead });
      expect(mock.git.getCommit(newHead)!.parent).toBeNull();
    });

    it("marks a rejected ref update as leaving main unchanged", async () => {
      const mock = useMock();
      const head = await seedTwoCommits(mock);
      mock.failNext(
        { method: "PATCH", pathPattern: /\/git\/refs\/heads\/main$/ },
        { status: 403 },
      );

      await expect(
        supportedCapability(
          makeAdapter().adapter,
          "historyRemoval",
        ).replaceHistory({ head, message: "replace" }),
      ).rejects.toMatchObject({ kind: "Forbidden", mainUnchanged: true });
      expect(mock.git.getRef(MAIN_BRANCH)).toBe(head);
    });
  });

  it("maps a 403 with retry-after to RateLimited with that many ms", async () => {
    const mock = useMock();
    await seedConfig(mock);
    mock.failNext(
      { method: "GET", pathPattern: /\/git\/ref\/heads\/main$/ },
      { status: 403, headers: { "retry-after": "30" } },
    );

    const { adapter } = makeAdapter();
    await expect(adapter.getHead()).rejects.toMatchObject({
      kind: "RateLimited",
      retryAfterMs: 30_000,
    });
  });

  it("maps a 403 with x-ratelimit-remaining 0 using x-ratelimit-reset and a fixed now", async () => {
    const mock = useMock();
    await seedConfig(mock);
    const nowMs = 1_700_000_000_000;
    const resetSeconds = Math.floor(nowMs / 1000) + 90;
    mock.failNext(
      { method: "GET", pathPattern: /\/git\/ref\/heads\/main$/ },
      {
        status: 403,
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(resetSeconds),
        },
      },
    );

    const { adapter } = makeAdapter({ now: () => nowMs });
    await expect(adapter.getHead()).rejects.toMatchObject({
      kind: "RateLimited",
      retryAfterMs: 90_000,
    });
  });

  it("maps a headerless 403 secondary-rate-limit message to the default 60s", async () => {
    const mock = useMock();
    await seedConfig(mock);
    mock.failNext(
      { method: "GET", pathPattern: /\/git\/ref\/heads\/main$/ },
      {
        status: 403,
        body: { message: "You have exceeded a secondary rate limit" },
      },
    );

    const { adapter } = makeAdapter();
    await expect(adapter.getHead()).rejects.toMatchObject({
      kind: "RateLimited",
      retryAfterMs: 60_000,
    });
  });

  it("maps a plain 403 to Forbidden", async () => {
    const mock = useMock();
    await seedConfig(mock);
    mock.failNext(
      { method: "GET", pathPattern: /\/git\/ref\/heads\/main$/ },
      {
        status: 403,
        body: { message: "Resource not accessible by personal access token" },
      },
    );

    const { adapter } = makeAdapter();
    await expect(adapter.getHead()).rejects.toMatchObject({
      kind: "Forbidden",
    });
  });

  it("maps 401 to Unauthorized", async () => {
    const mock = useMock();
    await seedConfig(mock);
    mock.failNext(
      { method: "GET", pathPattern: /\/git\/ref\/heads\/main$/ },
      { status: 401 },
    );

    const { adapter } = makeAdapter();
    await expect(adapter.getHead()).rejects.toMatchObject({
      kind: "Unauthorized",
    });
  });

  it("maps 500 to Server", async () => {
    const mock = useMock();
    await seedConfig(mock);
    mock.failNext(
      { method: "GET", pathPattern: /\/git\/ref\/heads\/main$/ },
      { status: 500 },
    );

    const { adapter } = makeAdapter();
    await expect(adapter.getHead()).rejects.toMatchObject({ kind: "Server" });
  });

  it("maps a network failure to Network, carrying the underlying cause", async () => {
    const mock = useMock();
    await seedConfig(mock);
    mock.failNext(
      { method: "GET", pathPattern: /\/git\/ref\/heads\/main$/ },
      { network: true },
    );

    const { adapter } = makeAdapter();
    const error: unknown = await adapter
      .getHead()
      .catch((caught: unknown) => caught);
    expect(isStorageError(error, "Network")).toBe(true);
    if (isStorageError(error, "Network")) {
      expect(error.cause).toBeDefined();
    }
  });

  it("maps a truncated tree response to TreeTruncated", async () => {
    const mock = useMock();
    const commitSha = await commitFiles(mock.git, {
      parent: null,
      files: { "a.md": "x" },
      message: "init",
      branch: MAIN_BRANCH,
    });
    mock.truncateTrees = true;

    const { adapter } = makeAdapter();
    await expect(adapter.listTree(commitSha)).rejects.toMatchObject({
      kind: "TreeTruncated",
    });
  });

  it("caches a blob after the first read, sending no second request", async () => {
    const mock = useMock();
    const commitSha = await commitFiles(mock.git, {
      parent: null,
      files: { "a.md": "hello" },
      message: "init",
      branch: MAIN_BRANCH,
    });

    const { adapter } = makeAdapter();
    const entries = await adapter.listTree(commitSha);
    const entry = entries.find((candidate) => candidate.path === "a.md");
    if (entry === undefined) {
      throw new Error("expected an a.md entry");
    }

    await adapter.readBlob(entry.sha);
    const countAfterFirst = mock.requests.filter((request) =>
      request.path.includes("/git/blobs/"),
    ).length;

    await adapter.readBlob(entry.sha);
    const countAfterSecond = mock.requests.filter((request) =>
      request.path.includes("/git/blobs/"),
    ).length;

    expect(countAfterSecond).toBe(countAfterFirst);
  });

  it("sends Authorization, Accept, X-GitHub-Api-Version and cache: no-store on every request", async () => {
    useMock();
    const calls: RequestInit[] = [];
    const capturingFetch: typeof fetch = async (input, init) => {
      calls.push(init ?? {});
      return fetch(input, init);
    };

    const { adapter } = makeAdapter({ fetch: capturingFetch });
    await adapter.inspect();

    expect(calls.length).toBeGreaterThan(0);
    for (const init of calls) {
      const headers = init.headers as Record<string, string>;
      expect(headers).toEqual({
        Authorization: `Bearer ${TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(init.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      });
      expect(init.cache).toBe("no-store");
    }
  });

  it("never places the access token in a request URL", async () => {
    const mock = useMock();
    await seedConfig(mock);

    const { adapter } = makeAdapter();
    await adapter.inspect();
    await adapter.getHead();

    for (const request of mock.requests) {
      expect(request.path).not.toContain(TOKEN);
    }
  });

  it("calls the default fetch without the adapter as receiver", async () => {
    const mock = useMock();
    const head = await seedConfig(mock);

    const original = globalThis.fetch;
    const receiverCheckingFetch = function (
      this: unknown,
      input: Parameters<typeof fetch>[0],
      init: Parameters<typeof fetch>[1],
    ): ReturnType<typeof fetch> {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      return original(input, init);
    };
    vi.stubGlobal("fetch", receiverCheckingFetch);

    try {
      const { adapter } = makeAdapter();
      expect(await adapter.getHead()).toBe(head);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe("history", () => {
    async function seedEdits(
      mock: MockGitHubRepo,
      path: string,
      count: number,
    ): Promise<string> {
      let parent: string | null = null;
      for (let i = 0; i < count; i++) {
        parent = await commitFiles(mock.git, {
          parent,
          files: { [path]: `version ${i}` },
          message: `edit ${i}`,
          branch: MAIN_BRANCH,
        });
      }
      return parent ?? "";
    }

    function commitListQueries(mock: MockGitHubRepo): URLSearchParams[] {
      return mock.requests
        .filter((request) => request.path.includes("/commits?"))
        .map((request) => new URL(request.path, "https://x").searchParams);
    }

    it("lists commits by sha and path with per_page set to the limit", async () => {
      const mock = useMock();
      const head = await seedEdits(mock, "dir/a b.md", 3);
      const { adapter } = makeAdapter();

      const commits = await adapter.listCommits({
        from: head,
        path: "dir/a b.md",
        limit: 50,
      });

      expect(commits).toHaveLength(3);
      const queries = commitListQueries(mock);
      expect(queries).toHaveLength(1);
      expect(Object.fromEntries(queries[0])).toEqual({
        sha: head,
        path: "dir/a b.md",
        per_page: "50",
        page: "1",
      });
    });

    it("pages by 100 when the limit is larger", async () => {
      const mock = useMock();
      const head = await seedEdits(mock, "a.md", 120);
      const { adapter } = makeAdapter();

      const commits = await adapter.listCommits({
        from: head,
        path: "a.md",
        limit: 110,
      });

      expect(commits).toHaveLength(110);
      expect(commits[0].message).toBe("edit 119");
      expect(commits[109].message).toBe("edit 10");
      expect(
        commitListQueries(mock).map((query) => [
          query.get("per_page"),
          query.get("page"),
        ]),
      ).toEqual([
        ["100", "1"],
        ["100", "2"],
      ]);
    });

    describe("findOldestCommit", () => {
      it("finds the oldest of many commits in two requests via the last link", async () => {
        const mock = useMock();
        const head = await seedEdits(mock, "a.md", 5);
        const { adapter } = makeAdapter();

        const oldest = await adapter.findOldestCommit({
          from: head,
          path: "a.md",
        });

        expect(oldest?.message).toBe("edit 0");
        expect(oldest?.parents).toEqual([]);
        expect(
          commitListQueries(mock).map((query) => [
            query.get("per_page"),
            query.get("page"),
          ]),
        ).toEqual([
          ["1", "1"],
          ["1", "5"],
        ]);
      });

      it("uses one request for a single commit", async () => {
        const mock = useMock();
        const head = await seedEdits(mock, "a.md", 1);
        const { adapter } = makeAdapter();

        const oldest = await adapter.findOldestCommit({
          from: head,
          path: "a.md",
        });

        expect(oldest?.sha).toBe(head);
        expect(commitListQueries(mock)).toHaveLength(1);
      });

      it("returns null when no commit touches the path", async () => {
        const mock = useMock();
        const head = await seedEdits(mock, "a.md", 2);
        const { adapter } = makeAdapter();

        expect(
          await adapter.findOldestCommit({ from: head, path: "other.md" }),
        ).toBeNull();
      });

      it("pages by 100 without a last link and returns the oldest commit", async () => {
        const mock = useMock();
        mock.commitListLinks = "withoutLast";
        const head = await seedEdits(mock, "a.md", 150);
        const { adapter } = makeAdapter();

        const oldest = await adapter.findOldestCommit({
          from: head,
          path: "a.md",
        });

        expect(oldest?.message).toBe("edit 0");
        expect(
          commitListQueries(mock).map((query) => [
            query.get("per_page"),
            query.get("page"),
          ]),
        ).toEqual([
          ["1", "1"],
          ["100", "1"],
          ["100", "2"],
        ]);
      });

      it("rejects an unknown from with NotFound", async () => {
        const mock = useMock();
        await seedEdits(mock, "a.md", 2);
        const { adapter } = makeAdapter();

        await expect(
          adapter.findOldestCommit({ from: "0".repeat(40), path: "a.md" }),
        ).rejects.toMatchObject({ kind: "NotFound", status: 404 });
      });

      it("maps a 403 with retry-after to RateLimited", async () => {
        const mock = useMock();
        const head = await seedEdits(mock, "a.md", 2);
        mock.failNext(
          { method: "GET", pathPattern: /\/commits\?/ },
          { status: 403, headers: { "retry-after": "30" } },
        );
        const { adapter } = makeAdapter();

        await expect(
          adapter.findOldestCommit({ from: head, path: "a.md" }),
        ).rejects.toMatchObject({ kind: "RateLimited", retryAfterMs: 30_000 });
      });
    });

    it("rejects listCommits on an empty repository with NotFound", async () => {
      useMock();
      const { adapter } = makeAdapter();

      await expect(
        adapter.listCommits({ from: "0".repeat(40), path: "a.md", limit: 1 }),
      ).rejects.toMatchObject({ kind: "NotFound", status: 409 });
    });

    it("reads a file at a commit through the contents API and caches its blob", async () => {
      const mock = useMock();
      const head = await commitFiles(mock.git, {
        parent: null,
        files: { "dir/ü n#?.md": "hello" },
        message: "init",
        branch: MAIN_BRANCH,
      });
      const { adapter } = makeAdapter();

      const file = await adapter.readFileAt(head, "dir/ü n#?.md");
      expect(file?.text).toBe("hello");
      await adapter.readBlob(file?.blobSha ?? "");

      expect(mock.requests.map((request) => request.path)).toEqual([
        `/repos/${OWNER}/${REPO}/contents/dir/%C3%BC%20n%23%3F.md?ref=${head}`,
      ]);
    });

    it("falls back to the blob API for a file over 1 MB", async () => {
      const mock = useMock();
      const text = "x".repeat(1024 * 1024 + 1);
      const head = await commitFiles(mock.git, {
        parent: null,
        files: { "big.md": text },
        message: "init",
        branch: MAIN_BRANCH,
      });
      const { adapter } = makeAdapter();

      const file = await adapter.readFileAt(head, "big.md");

      expect(file?.text).toBe(text);
      expect(
        mock.requests.filter((request) => request.path.includes("/git/blobs/")),
      ).toHaveLength(1);
    });
  });
});

describe("GitHubAdapter conditional getHead", () => {
  function captureHeadRequests(): {
    fetch: typeof fetch;
    ifNoneMatch: (string | null)[];
    statuses: number[];
  } {
    const ifNoneMatch: (string | null)[] = [];
    const statuses: number[] = [];
    const capturingFetch: typeof fetch = async (input, init) => {
      const isHead = String(input).endsWith(`/git/ref/heads/${MAIN_BRANCH}`);
      if (isHead) {
        ifNoneMatch.push(new Headers(init?.headers).get("if-none-match"));
      }
      const response = await fetch(input, init);
      if (isHead) statuses.push(response.status);
      return response;
    };
    return { fetch: capturingFetch, ifNoneMatch, statuses };
  }

  const HEAD_REF = {
    method: "GET",
    pathPattern: /\/git\/ref\/heads\/main$/,
  };

  it("sends no validator first, then the memoised ETag, and reuses the head on 304", async () => {
    const mock = useMock();
    const head = await seedConfig(mock);
    const {
      fetch: capturingFetch,
      ifNoneMatch,
      statuses,
    } = captureHeadRequests();
    const { adapter } = makeAdapter({ fetch: capturingFetch });

    expect(await adapter.getHead()).toBe(head);
    expect(await adapter.getHead()).toBe(head);

    expect(statuses).toEqual([200, 304]);
    expect(ifNoneMatch[0]).toBeNull();
    expect(ifNoneMatch[1]).toBe(`W/"${head}"`);
  });

  it("returns and memoises the new head after main moves", async () => {
    const mock = useMock();
    const first = await seedConfig(mock);
    const {
      fetch: capturingFetch,
      ifNoneMatch,
      statuses,
    } = captureHeadRequests();
    const { adapter } = makeAdapter({ fetch: capturingFetch });
    await adapter.getHead();

    const second = await commitFiles(mock.git, {
      parent: first,
      files: { "a.md": "a" },
      message: "second",
      branch: MAIN_BRANCH,
    });
    expect(await adapter.getHead()).toBe(second);
    expect(await adapter.getHead()).toBe(second);

    expect(statuses).toEqual([200, 200, 304]);
    expect(ifNoneMatch).toEqual([null, `W/"${first}"`, `W/"${second}"`]);
  });

  it("keeps the memo across an error response", async () => {
    const mock = useMock();
    const head = await seedConfig(mock);
    const { fetch: capturingFetch, ifNoneMatch } = captureHeadRequests();
    const { adapter } = makeAdapter({ fetch: capturingFetch });
    await adapter.getHead();

    mock.failNext(HEAD_REF, { status: 500 });
    await expect(adapter.getHead()).rejects.toBeDefined();
    expect(await adapter.getHead()).toBe(head);

    expect(ifNoneMatch).toEqual([null, `W/"${head}"`, `W/"${head}"`]);
  });

  it("records the rate limit carried by a 304", async () => {
    const mock = useMock();
    const head = await seedConfig(mock);
    const now = 1_000_000;
    const { adapter } = makeAdapter({
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (response.status !== 304) return response;
        return new Response(null, {
          status: 304,
          headers: {
            "x-ratelimit-remaining": "4321",
            "x-ratelimit-reset": String(now / 1000),
          },
        });
      },
    });
    await adapter.getHead();
    const rateLimit = supportedCapability(adapter, "observedRateLimit");
    expect(rateLimit.current()).toBeNull();

    expect(await adapter.getHead()).toBe(head);
    expect(rateLimit.current()).toEqual({
      remaining: 4321,
      resetAt: now,
    });
  });
});

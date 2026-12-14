import type { Argon2idFunction } from "../../crypto/argon2";
import { argon2idInWorker } from "../../crypto/argon2";
import type { Keyring } from "../../crypto/keyring";
import { deriveKeyring } from "../../crypto/keyring";
import { toBase64 } from "../../crypto/base64";
import { encryptPath } from "../../crypto/name-cipher";
import { encryptNote } from "../../crypto/note-cipher";
import { parseRepoConfig } from "../../crypto/repo-config";
import { encodeDeviceTrailer } from "../../changes/device-trailer";
import type { StorageErrorKind } from "../../forge/errors";
import { StorageError } from "../../forge/errors";
import {
  FakeForgeAdapter,
  type FakeForgeAdapterShares,
} from "../../forge/fake/fake-forge-adapter";
import {
  commitFiles,
  InMemoryGitRepo,
  type GitObjectsSnapshot,
} from "../../forge/fake/in-memory-git-repo";
import {
  createFakeShareStore,
  type FakeShareStore,
} from "../../forge/fake/fake-share-store";
import type { StorageAdapter } from "../../forge/storage-adapter";
import type {
  StorageProvider,
  RepositorySummary,
} from "../../forge/storage-provider";
import type { ProviderId } from "../../forge/repo-coordinates";
import {
  GITHUB_WRITE_LIMITS,
  gitHubCommitCost,
} from "../../forge/github/github-adapter";
import { createGitHubProvider } from "../../forge/github/github-provider";
import type {
  StorageAdapterFactory,
  StorageProviderRegistry,
} from "../../forge/registry";
import {
  INITIALIZE_SUBJECT,
  MAIN_BRANCH,
  REPO_CONFIG_PATH,
  FORMAT_VERSION,
  SAVE_SUBJECT,
  TRAILER,
} from "../../format/v1";
import { generateLargeTreeRepo } from "../sample-notes-repo/generate-sample-notes-repo";
import { LARGE_TREE_REPO_KEY } from "../sample-notes-repo/large-tree-source";
import { SAMPLE_NOTES_REPO_PASSPHRASE } from "../sample-notes-repo/sample-source";
import { SHOWCASE_REPO_KEY } from "../sample-notes-repo/showcase-source";
import {
  createAdapterFor,
  createSampleNotesRepoAdapter,
  createSampleSearchRepoAdapter,
  createSampleShowcaseRepoAdapter,
  createSampleTrashRepoAdapter,
  sampleNotesRepo,
} from "../sample-notes-repo/seed-sample-notes-repo";
import { delay, type ForgeLatency, withLatency } from "./forge-latency";
import { createForgeHolds, type HoldableOperation } from "./forge-hold";
import { createLazyForgeAdapter } from "./lazy-forge-adapter";

export const FAKE_FORGE_BANNER = "Test mode: fake forge, no network";
export const FAKE_FORGE_INVALID_TOKEN = "invalid-token";
export const FAKE_FORGE_NO_REPOSITORIES_TOKEN = "no-repositories-token";
export const SECOND_FAKE_FORGE_NAME = "Fakelab";
export const SECOND_FAKE_FORGE_URL_PREFIX = "https://fakelab.test/";
// Stands in for the second real provider so the login UI can be exercised with
// several providers; only its display name and fixtures differ.
const SECOND_FAKE_FORGE_ID: ProviderId = "gitlab";
export const FAKE_FORGE_CONTROLS_KEY = "__commitNoteFakeForge";

export interface FakeForgeControls {
  /**
   * Commit as another device would: write `markdown` at the note path
   * (created or replaced), in the fixture repo `repoKey` ("sample/notes").
   */
  editNote(
    repoKey: string,
    notePath: readonly string[],
    markdown: string,
    passphrase?: string,
    deviceName?: string,
  ): Promise<void>;
  /** Messages of the commits on main of `repoKey`, newest first. */
  commitMessages(repoKey: string): string[];
  /**
   * Commit a repo config whose key check no longer matches, as a passphrase
   * change on another device would.
   */
  changeRepoKey(repoKey: string): Promise<void>;
  /** Paths of all files in the tree of main's head commit of `repoKey`. */
  headPaths(repoKey: string): Promise<string[]>;
  /** Objects and main head of `repoKey`, to hand to another browser context. */
  exportRepo(repoKey: string): string;
  /**
   * Fast-forward `repoKey` to a state exported by another browser context,
   * as if that context's commits were pushed from another device.
   */
  adoptRepo(repoKey: string, exported: string): void;
  /**
   * SHAs passed to `readBlob` on that fixture since page load, in call
   * order.
   */
  blobReads(repoKey: string): readonly string[];
  /** How many `getHead` calls that fixture has received, failed ones included. */
  getHeadCount(repoKey: string): number;
  /** How many `listTree` calls that fixture has received, failed ones included. */
  listTreeCount(repoKey: string): number;
  /**
   * Make the next call of `operation` on that fixture fail with a
   * StorageError of `kind` (or "stale" for commit and replaceHistory).
   */
  failNext(
    repoKey: string,
    operation: HoldableOperation,
    kind: StorageErrorKind | "stale",
  ): void;
  /** Drop the failures queued by `failNext` for `operation` on that fixture. */
  clearFailures(repoKey: string, operation: HoldableOperation): void;
  /**
   * Make every call of `operation` on that fixture wait until `release`. A
   * `failNext` registered before the release applies to the released call.
   */
  hold(repoKey: string, operation: HoldableOperation): void;
  /** Resume the calls held on `operation`, in call order, and stop holding. */
  release(repoKey: string, operation: HoldableOperation): void;
}

function createRejectingAdapter(makeError: () => StorageError): StorageAdapter {
  const reject = () => Promise.reject(makeError());
  return {
    limits: GITHUB_WRITE_LIMITS,
    commitCost: gitHubCommitCost,
    inspect: reject,
    initialize: reject,
    getHead: reject,
    listTree: reject,
    listCommits: reject,
    findOldestCommit: reject,
    readFileAt: reject,
    readBlob: reject,
    readBlobBytes: reject,
    commit: reject,
    shareHost: { maxImages: 20, create: reject, update: reject, delete: reject },
  };
}

function unauthorizedAdapter(): StorageAdapter {
  return createRejectingAdapter(() => new StorageError("Unauthorized"));
}

function notFoundAdapter(): StorageAdapter {
  return createRejectingAdapter(
    () =>
      new StorageError("NotFound", {
        message: "No such fixture repository in fake forge mode",
      }),
  );
}

async function createForeignRepoAdapter(
  shares: FakeForgeAdapterShares,
): Promise<FakeForgeAdapter> {
  const repo = new InMemoryGitRepo();
  await commitFiles(repo, {
    parent: null,
    files: {
      "README.md": "# Not a notes repo\n",
      "index.js": 'console.log("hello");\n',
    },
    message: INITIALIZE_SUBJECT,
    branch: MAIN_BRANCH,
  });
  return new FakeForgeAdapter({ repo, shares });
}

async function createAlmostEmptyRepoAdapter(
  shares: FakeForgeAdapterShares,
): Promise<FakeForgeAdapter> {
  const repo = new InMemoryGitRepo();
  await commitFiles(repo, {
    parent: null,
    files: {
      "README.md": "# notes\n",
      LICENSE: "MIT License\n",
      ".gitignore": "node_modules/\n",
    },
    message: "Initial commit",
    branch: MAIN_BRANCH,
  });
  return new FakeForgeAdapter({ repo, shares });
}

async function createNewerRepoAdapter(
  shares: FakeForgeAdapterShares,
): Promise<FakeForgeAdapter> {
  const sampleConfigText = sampleNotesRepo.commits[0].files[REPO_CONFIG_PATH];
  const newerConfig = JSON.parse(sampleConfigText) as Record<string, unknown>;
  newerConfig.formatVersion = 2;
  const newerConfigText = JSON.stringify(newerConfig, null, 2) + "\n";

  const repo = new InMemoryGitRepo();
  await commitFiles(repo, {
    parent: null,
    files: { [REPO_CONFIG_PATH]: newerConfigText },
    message: INITIALIZE_SUBJECT,
    branch: MAIN_BRANCH,
  });
  return new FakeForgeAdapter({ repo, shares });
}

export async function createFakeForge(options?: {
  readonly argon2id?: Argon2idFunction;
  readonly latency?: ForgeLatency;
  readonly shareStorage?: Pick<Storage, "getItem" | "setItem">;
}): Promise<{
  factory: StorageAdapterFactory;
  registry: StorageProviderRegistry;
  controls: FakeForgeControls;
  shareStore: FakeShareStore;
}> {
  const argon2id = options?.argon2id ?? argon2idInWorker;
  const latency = options?.latency;
  const shareStore = createFakeShareStore(options?.shareStorage);
  const githubShares = { store: shareStore, provider: "github" } as const;
  const gitlabShares = { store: shareStore, provider: "gitlab" } as const;
  const holds = createForgeHolds();
  const slowed = (repoKey: string, adapter: StorageAdapter): StorageAdapter =>
    holds.wrap(
      repoKey,
      latency === undefined ? adapter : withLatency(adapter, latency),
    );

  const fixtures = new Map<string, StorageAdapter>([
    ["sample/notes", await createSampleNotesRepoAdapter({ shares: githubShares })],
    ["sample/empty", new FakeForgeAdapter({ defaultBranch: "master", shares: githubShares })],
    ["sample/empty-read-only", new FakeForgeAdapter({ canWrite: false, shares: githubShares })],
    [
      "sample/read-only",
      await createSampleNotesRepoAdapter({ canWrite: false, shares: githubShares }),
    ],
    ["sample/foreign", await createForeignRepoAdapter(githubShares)],
    ["sample/newer", await createNewerRepoAdapter(githubShares)],
    ["sample/search", await createSampleSearchRepoAdapter({ shares: githubShares })],
    ["sample/trash", await createSampleTrashRepoAdapter({ shares: githubShares })],
    [
      SHOWCASE_REPO_KEY,
      await createSampleShowcaseRepoAdapter({ shares: githubShares }),
    ],
    [
      LARGE_TREE_REPO_KEY,
      createLazyForgeAdapter(async () =>
        createAdapterFor(await generateLargeTreeRepo(argon2id), {
          shares: githubShares,
        }),
      ),
    ],
    ["sample/almost-empty", await createAlmostEmptyRepoAdapter(githubShares)],
    ["sample/public-empty", new FakeForgeAdapter({ shares: githubShares })],
  ]);
  const publicFixtures: ReadonlySet<string> = new Set(["sample/public-empty"]);

  const keyrings = new Map<string, Promise<Keyring>>();

  function fixtureAdapter(repoKey: string): FakeForgeAdapter {
    const key = repoKey.toLowerCase();
    const adapter = fixtures.get(key) ?? secondFixtures.get(key);
    if (!(adapter instanceof FakeForgeAdapter)) {
      throw new Error(`No fake forge fixture named '${repoKey}'`);
    }
    return adapter;
  }

  async function fixtureConfigText(
    repoKey: string,
    adapter: FakeForgeAdapter,
  ): Promise<string> {
    const inspection = await adapter.inspect();
    const repoConfigText =
      inspection.kind === "populated"
        ? (inspection.main?.repoConfigText ?? null)
        : null;
    if (repoConfigText === null) {
      throw new Error(`Fake forge fixture '${repoKey}' has no repo config`);
    }
    return repoConfigText;
  }

  async function keyringFor(
    repoKey: string,
    adapter: FakeForgeAdapter,
    passphrase: string,
  ): Promise<Keyring> {
    const cacheKey = repoKey.toLowerCase();
    let cached = keyrings.get(cacheKey);
    if (cached === undefined) {
      cached = (async () => {
        const repoConfigText = await fixtureConfigText(repoKey, adapter);
        const parsed = parseRepoConfig(repoConfigText);
        if (parsed.kind !== "valid") {
          throw new Error(
            `Fake forge fixture '${repoKey}' has an invalid repo config`,
          );
        }
        return deriveKeyring(passphrase, parsed.config.kdf, argon2id);
      })();
      keyrings.set(cacheKey, cached);
    }
    return cached;
  }

  const controls: FakeForgeControls = {
    async editNote(repoKey, notePath, markdown, passphrase, deviceName) {
      const adapter = fixtureAdapter(repoKey);
      const keyring = await keyringFor(
        repoKey,
        adapter,
        passphrase ?? SAMPLE_NOTES_REPO_PASSPHRASE,
      );
      const storedPath = await encryptPath(keyring, notePath);
      const text = await encryptNote(keyring, markdown);
      await adapter.pushFromAnotherDevice(
        [{ kind: "upsert-text", path: storedPath, text }],
        deviceName === undefined
          ? SAVE_SUBJECT
          : `${SAVE_SUBJECT}\n\n${TRAILER.format}: ${FORMAT_VERSION}\n${TRAILER.device}: ${await encodeDeviceTrailer(deviceName, keyring.contentKey)}`,
      );
    },
    commitMessages(repoKey) {
      const { repo } = fixtureAdapter(repoKey);
      const messages: string[] = [];
      let sha = repo.getRef("main") ?? null;
      while (sha !== null) {
        const commit = repo.getCommit(sha);
        if (commit === undefined) break;
        messages.push(commit.message);
        sha = commit.parent;
      }
      return messages;
    },
    async changeRepoKey(repoKey) {
      const adapter = fixtureAdapter(repoKey);
      const configText = await fixtureConfigText(repoKey, adapter);
      const config = JSON.parse(configText) as Record<string, unknown>;
      config.keyCheck = toBase64(new Uint8Array(32).fill(7));
      await adapter.pushFromAnotherDevice(
        [
          {
            kind: "upsert-text",
            path: REPO_CONFIG_PATH,
            text: JSON.stringify(config, null, 2) + "\n",
          },
        ],
        SAVE_SUBJECT,
      );
    },
    async headPaths(repoKey) {
      const { repo } = fixtureAdapter(repoKey);
      const head = repo.getRef(MAIN_BRANCH);
      const commit = head === undefined ? undefined : repo.getCommit(head);
      if (commit === undefined) return [];
      const entries = await repo.listTreeEntries(commit.tree);
      return entries
        .filter((entry) => entry.type === "blob")
        .map((entry) => entry.path);
    },
    exportRepo(repoKey) {
      const { repo } = fixtureAdapter(repoKey);
      return JSON.stringify({
        objects: repo.exportObjects(),
        main: repo.getRef(MAIN_BRANCH) ?? null,
      });
    },
    adoptRepo(repoKey, exported) {
      const { repo } = fixtureAdapter(repoKey);
      const { objects, main } = JSON.parse(exported) as {
        objects: GitObjectsSnapshot;
        main: string | null;
      };
      repo.importObjects(objects);
      if (main !== null) repo.setRef(MAIN_BRANCH, main);
    },
    blobReads(repoKey) {
      return [...fixtureAdapter(repoKey).blobReads];
    },
    getHeadCount(repoKey) {
      return fixtureAdapter(repoKey).getHeadCalls;
    },
    listTreeCount(repoKey) {
      return fixtureAdapter(repoKey).listTreeCalls;
    },
    failNext(repoKey, operation, kind) {
      const adapter = fixtureAdapter(repoKey);
      adapter.failNext(
        operation,
        kind === "stale" ? "stale" : new StorageError(kind),
      );
    },
    clearFailures(repoKey, operation) {
      fixtureAdapter(repoKey).clearFailures(operation);
    },
    hold(repoKey, operation) {
      holds.hold(repoKey, operation);
    },
    release(repoKey, operation) {
      holds.release(repoKey, operation);
    },
  };

  const wrappedFixtures = new WeakMap<StorageAdapter, StorageAdapter>();
  const fixtureFactory =
    (fixtureMap: ReadonlyMap<string, StorageAdapter>): StorageAdapterFactory =>
    (coordinates, factoryOptions) => {
      if (factoryOptions.accessToken === FAKE_FORGE_INVALID_TOKEN) {
        return slowed(
          `${coordinates.owner}/${coordinates.repo}`,
          unauthorizedAdapter(),
        );
      }
      const key = `${coordinates.owner}/${coordinates.repo}`.toLowerCase();
      const fixture = fixtureMap.get(key);
      if (fixture === undefined) return slowed(key, notFoundAdapter());
      let wrapped = wrappedFixtures.get(fixture);
      if (wrapped === undefined) {
        wrapped = slowed(key, fixture);
        wrappedFixtures.set(fixture, wrapped);
      }
      return wrapped;
    };
  const factory = fixtureFactory(fixtures);

  function fakeProvider(options: {
    readonly base: StorageProvider;
    readonly fixtures: ReadonlyMap<string, StorageAdapter>;
    readonly publicFixtures?: ReadonlySet<string>;
    readonly urlPrefix: string;
    readonly createAdapter: StorageAdapterFactory;
  }): StorageProvider {
    const provider = options.base.id;
    const repositories: RepositorySummary[] = [...options.fixtures.keys()].map(
      (key) => {
        const [owner, repo] = key.split("/");
        return {
          coordinates: { provider, owner, repo },
          url: `${options.urlPrefix}${key}`,
          private: options.publicFixtures?.has(key) !== true,
        };
      },
    );
    return {
      ...options.base,
      listRepositories: async (accessToken) => {
        if (latency !== undefined) await delay(latency.listRepositoriesMs);
        if (accessToken === FAKE_FORGE_INVALID_TOKEN) {
          throw new StorageError("Unauthorized");
        }
        if (accessToken === FAKE_FORGE_NO_REPOSITORIES_TOKEN) return [];
        return repositories;
      },
      createAdapter: options.createAdapter,
    };
  }

  const secondFixtures = new Map<string, StorageAdapter>([
    ["team/notes", await createSampleNotesRepoAdapter({ shares: gitlabShares })],
    ["team/empty", new FakeForgeAdapter({ shares: gitlabShares })],
  ]);

  const secondFactory = fixtureFactory(secondFixtures);

  const registry = {
    github: fakeProvider({
      base: createGitHubProvider(),
      fixtures,
      publicFixtures,
      urlPrefix: "https://github.com/",
      createAdapter: factory,
    }),
    gitlab: fakeProvider({
      base: {
        id: SECOND_FAKE_FORGE_ID,
        name: SECOND_FAKE_FORGE_NAME,
        accessTokenHint: "A Fakelab token with the write_repository scope.",
        accessTokenCreationUrl: () => `${SECOND_FAKE_FORGE_URL_PREFIX}tokens/new`,
        repositoryCreationUrl: () => `${SECOND_FAKE_FORGE_URL_PREFIX}projects/new`,
        listRepositories: () => Promise.resolve([]),
        createAdapter: secondFactory,
      },
      fixtures: secondFixtures,
      urlPrefix: SECOND_FAKE_FORGE_URL_PREFIX,
      createAdapter: secondFactory,
    }),
  };

  return { factory, registry, controls, shareStore };
}

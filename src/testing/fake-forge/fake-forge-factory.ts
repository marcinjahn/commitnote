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
import { fakeForgeCapabilities } from "../../forge/fake/fake-forge-capabilities";
import {
  createFakeShareStore,
  type FakeShareStore,
} from "../../forge/fake/fake-share-store";
import type { ProviderCapabilities } from "../../forge/provider-capabilities";
import type { StorageAdapter } from "../../forge/storage-adapter";
import type {
  StorageProvider,
  RepositorySummary,
} from "../../forge/storage-provider";
import { accessTokenLoginOf } from "../../forge/testing/login-method-access";
import type { ProviderId } from "../../forge/provider-id";
import type { RepoCoordinatesOf } from "../../forge/repo-coordinates";
import {
  GITHUB_WRITE_LIMITS,
  gitHubCommitCost,
} from "../../forge/github/github-adapter";
import { GITHUB_DATA_DELETION } from "../../forge/github/github-capabilities";
import { GITLAB_DATA_DELETION } from "../../forge/gitlab/gitlab-capabilities";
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
import { createFakeNativeStorage } from "./fake-native-storage";
import { createLazyForgeAdapter } from "./lazy-forge-adapter";

export const FAKE_FORGE_BANNER = "Test mode: fake forge, no network";
export const FAKE_FORGE_INVALID_TOKEN = "invalid-token";
export const FAKE_FORGE_NO_REPOSITORIES_TOKEN = "no-repositories-token";
export const SECOND_FAKE_FORGE_NAME = "Fakelab";
export const SECOND_FAKE_FORGE_URL_PREFIX = "https://fakelab.test/";
// Stands in for the second real provider so the login UI can be exercised with
// several providers; only its display name and fixtures differ.
const SECOND_FAKE_FORGE_ID = "gitlab" satisfies ProviderId;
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
  /**
   * Delete a Native storage notes repo as another device would: sessions
   * already using it get `NotFound` from then on, and the ID can be created
   * again, empty.
   */
  deleteNotesRepo(notesRepoId: string): void;
}

/** Share store provider and declared capabilities of one fake provider slot. */
interface FakeForgeSlot {
  readonly shares: FakeForgeAdapterShares;
  readonly capabilities: ProviderCapabilities;
}

function createRejectingAdapter(
  makeError: () => StorageError,
  capabilities: ProviderCapabilities,
): StorageAdapter {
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
    shareHost: { create: reject, update: reject, delete: reject },
    capabilities: {
      atomicCommits: { kind: "native" },
      historyRemoval: { supported: true, replaceHistory: reject },
      blobPreUpload: { supported: true, createBlob: reject },
      observedRateLimit: { supported: true, current: () => null },
      sharing: capabilities.sharing,
      repositoryLink: capabilities.repositoryLink,
      dataDeletion:
        capabilities.dataDeletion.by === "app"
          ? {
              by: "app",
              deleteNotesRepo: reject,
              notesRepoExists: reject,
            }
          : capabilities.dataDeletion,
    },
  };
}

function unauthorizedAdapter(
  capabilities: ProviderCapabilities,
): StorageAdapter {
  return createRejectingAdapter(
    () => new StorageError("Unauthorized"),
    capabilities,
  );
}

function notFoundAdapter(capabilities: ProviderCapabilities): StorageAdapter {
  return createRejectingAdapter(
    () =>
      new StorageError("NotFound", {
        message: "No such fixture repository in fake forge mode",
      }),
    capabilities,
  );
}

async function createForeignRepoAdapter(
  slot: FakeForgeSlot,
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
  return new FakeForgeAdapter({ repo, ...slot });
}

async function createAlmostEmptyRepoAdapter(
  slot: FakeForgeSlot,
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
  return new FakeForgeAdapter({ repo, ...slot });
}

async function createNewerRepoAdapter(
  slot: FakeForgeSlot,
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
  return new FakeForgeAdapter({ repo, ...slot });
}

export async function createFakeForge(options?: {
  readonly argon2id?: Argon2idFunction;
  readonly latency?: ForgeLatency;
  readonly shareStorage?: Pick<Storage, "getItem" | "setItem">;
  /** Adds the fake Native storage provider and its notes repos. */
  readonly nativeStorage?: boolean;
}): Promise<{
  factory: StorageAdapterFactory;
  registry: StorageProviderRegistry;
  controls: FakeForgeControls;
  shareStore: FakeShareStore;
}> {
  const argon2id = options?.argon2id ?? argon2idInWorker;
  const latency = options?.latency;
  const shareStore = createFakeShareStore(options?.shareStorage);
  const githubSlot: FakeForgeSlot = {
    shares: { store: shareStore, provider: "github" },
    capabilities: fakeForgeCapabilities(20, GITHUB_DATA_DELETION),
  };
  const gitlabSlot: FakeForgeSlot = {
    shares: { store: shareStore, provider: "gitlab" },
    capabilities: fakeForgeCapabilities(9, GITLAB_DATA_DELETION),
  };
  const holds = createForgeHolds();
  const slowed = (repoKey: string, adapter: StorageAdapter): StorageAdapter =>
    holds.wrap(
      repoKey,
      latency === undefined ? adapter : withLatency(adapter, latency),
    );

  const fixtures = new Map<string, StorageAdapter>([
    ["sample/notes", await createSampleNotesRepoAdapter({ ...githubSlot })],
    [
      "sample/empty",
      new FakeForgeAdapter({ defaultBranch: "master", ...githubSlot }),
    ],
    [
      "sample/empty-read-only",
      new FakeForgeAdapter({ canWrite: false, ...githubSlot }),
    ],
    [
      "sample/read-only",
      await createSampleNotesRepoAdapter({ canWrite: false, ...githubSlot }),
    ],
    ["sample/foreign", await createForeignRepoAdapter(githubSlot)],
    ["sample/newer", await createNewerRepoAdapter(githubSlot)],
    ["sample/search", await createSampleSearchRepoAdapter({ ...githubSlot })],
    ["sample/trash", await createSampleTrashRepoAdapter({ ...githubSlot })],
    [
      SHOWCASE_REPO_KEY,
      await createSampleShowcaseRepoAdapter({ ...githubSlot }),
    ],
    [
      LARGE_TREE_REPO_KEY,
      createLazyForgeAdapter(githubSlot.capabilities, async () =>
        createAdapterFor(await generateLargeTreeRepo(argon2id), {
          ...githubSlot,
        }),
      ),
    ],
    ["sample/almost-empty", await createAlmostEmptyRepoAdapter(githubSlot)],
    ["sample/public-empty", new FakeForgeAdapter({ ...githubSlot })],
  ]);
  const publicFixtures: ReadonlySet<string> = new Set(["sample/public-empty"]);

  const keyrings = new Map<string, Promise<Keyring>>();

  function fixtureAdapter(repoKey: string): FakeForgeAdapter {
    const key = repoKey.toLowerCase();
    const adapter =
      fixtures.get(key) ??
      secondFixtures.get(key) ??
      nativeStorage?.notesRepos.get(key);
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
    deleteNotesRepo(notesRepoId) {
      if (nativeStorage === null) {
        throw new Error("The fake forge has no Native storage");
      }
      nativeStorage.deleteNotesRepo(notesRepoId.toLowerCase());
    },
  };

  const wrappedFixtures = new WeakMap<StorageAdapter, StorageAdapter>();
  const fixtureFactory =
    (
      fixtureMap: ReadonlyMap<string, StorageAdapter>,
      capabilities: ProviderCapabilities,
    ): StorageAdapterFactory =>
    (coordinates, factoryOptions) => {
      if (coordinates.provider === "native") {
        return notFoundAdapter(capabilities);
      }
      if (factoryOptions.accessToken === FAKE_FORGE_INVALID_TOKEN) {
        return slowed(
          `${coordinates.owner}/${coordinates.repo}`,
          unauthorizedAdapter(capabilities),
        );
      }
      const key = `${coordinates.owner}/${coordinates.repo}`.toLowerCase();
      const fixture = fixtureMap.get(key);
      if (fixture === undefined)
        return slowed(key, notFoundAdapter(capabilities));
      let wrapped = wrappedFixtures.get(fixture);
      if (wrapped === undefined) {
        wrapped = slowed(key, fixture);
        wrappedFixtures.set(fixture, wrapped);
      }
      return wrapped;
    };
  const factory = fixtureFactory(fixtures, githubSlot.capabilities);

  function fakeProvider<P extends "github" | "gitlab">(options: {
    readonly base: StorageProvider<P>;
    readonly capabilities: ProviderCapabilities;
    readonly fixtures: ReadonlyMap<string, StorageAdapter>;
    readonly publicFixtures?: ReadonlySet<string>;
    readonly urlPrefix: string;
    readonly createAdapter: NoInfer<StorageProvider<P>["createAdapter"]>;
  }): StorageProvider<P> {
    const provider = options.base.id;
    const repositories: RepositorySummary<P>[] = [
      ...options.fixtures.keys(),
    ].map((key) => {
        const [owner, repo] = key.split("/");
        return {
          // TypeScript cannot resolve RepoCoordinatesOf for a generic forge id.
          coordinates: { provider, owner, repo } as RepoCoordinatesOf<P>,
          url: `${options.urlPrefix}${key}`,
          private: options.publicFixtures?.has(key) !== true,
        };
      },
    );
    return {
      ...options.base,
      capabilities: options.capabilities,
      loginMethod: {
        ...accessTokenLoginOf(options.base),
        listRepositories: async (accessToken) => {
          if (latency !== undefined) await delay(latency.listRepositoriesMs);
          if (accessToken === FAKE_FORGE_INVALID_TOKEN) {
            throw new StorageError("Unauthorized");
          }
          if (accessToken === FAKE_FORGE_NO_REPOSITORIES_TOKEN) return [];
          return repositories;
        },
      },
      createAdapter: options.createAdapter,
    };
  }

  const secondFixtures = new Map<string, StorageAdapter>([
    ["team/notes", await createSampleNotesRepoAdapter({ ...gitlabSlot })],
    ["team/empty", new FakeForgeAdapter({ ...gitlabSlot })],
  ]);

  const secondFactory = fixtureFactory(secondFixtures, gitlabSlot.capabilities);

  const nativeStorage = options?.nativeStorage
    ? await createFakeNativeStorage({
        shares: { store: shareStore, provider: "native" },
        latency,
        wrap: slowed,
      })
    : null;

  const registry: StorageProviderRegistry = {
    github: fakeProvider({
      base: createGitHubProvider(),
      capabilities: githubSlot.capabilities,
      fixtures,
      publicFixtures,
      urlPrefix: "https://github.com/",
      createAdapter: factory,
    }),
    gitlab: fakeProvider<typeof SECOND_FAKE_FORGE_ID>({
      base: {
        id: SECOND_FAKE_FORGE_ID,
        name: SECOND_FAKE_FORGE_NAME,
        capabilities: gitlabSlot.capabilities,
        loginMethod: {
          kind: "access-token-and-repository",
          accessTokenHint: "A Fakelab token with the write_repository scope.",
          accessTokenCreationUrl: () =>
            `${SECOND_FAKE_FORGE_URL_PREFIX}tokens/new`,
          repositoryCreationUrl: () =>
            `${SECOND_FAKE_FORGE_URL_PREFIX}projects/new`,
          listRepositories: () => Promise.resolve([]),
        },
        createAdapter: secondFactory,
      },
      capabilities: gitlabSlot.capabilities,
      fixtures: secondFixtures,
      urlPrefix: SECOND_FAKE_FORGE_URL_PREFIX,
      createAdapter: secondFactory,
    }),
    ...(nativeStorage === null ? {} : { native: nativeStorage.provider }),
  };

  return { factory, registry, controls, shareStore };
}

import { SHARE_FILE, isShareImageFileName } from "../share-files";
import { ShareReadError } from "../share-host";
import type {
  HostedShare,
  ShareLocator,
  ShareLocatorOf,
  ShareReader,
  ShareReaders,
} from "../share-host";
import type { BuildConfiguredProviderId, ProviderId } from "../provider-id";

export const FAKE_SHARE_STORE_KEY = "__commitNoteFakeShares";

/** Native storage has no fake share host; fake shares live on the forges only. */
export type FakeShareProviderId = Exclude<ProviderId, BuildConfiguredProviderId>;

export const DEFAULT_SHARE_PROVIDER: FakeShareProviderId = "github";

const FIRST_SNIPPET_ID = 1000;

export interface FakeShareStore {
  create(
    provider: FakeShareProviderId,
    files: Readonly<Record<string, string>>,
  ): ShareLocator;
  update(locator: ShareLocator, files: Readonly<Record<string, string>>): boolean;
  delete(locator: ShareLocator): boolean;
  read(locator: ShareLocator): Readonly<Record<string, string>> | null;
}

interface StoredShares {
  nextSnippetId: number;
  shares: Record<string, Record<string, string>>;
}

function inMemoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

function randomHex(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length / 2));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface FakeShareProvider<P extends ProviderId> {
  keyOf(locator: ShareLocatorOf<P>): string;
  create(state: StoredShares): ShareLocatorOf<P>;
}

const FAKE_SHARE_PROVIDERS: {
  readonly [P in FakeShareProviderId]: FakeShareProvider<P>;
} = {
  github: {
    keyOf: (locator) => `gh:${locator.gistId}`,
    create: () => ({ provider: "github", gistId: randomHex(32) }),
  },
  gitlab: {
    keyOf: (locator) => `gl:${locator.snippetId}`,
    create: (state) => {
      const snippetId = String(state.nextSnippetId);
      state.nextSnippetId += 1;
      return { provider: "gitlab", snippetId };
    },
  },
};

function shareKey(locator: ShareLocator): string | null {
  switch (locator.provider) {
    case "github":
    case "gitlab":
      return fakeShareKey(locator);
    case "native":
      return null;
  }
}

function fakeShareKey<P extends FakeShareProviderId>(
  locator: ShareLocatorOf<P>,
): string {
  const provider: FakeShareProvider<P> = FAKE_SHARE_PROVIDERS[locator.provider];
  return provider.keyOf(locator);
}

export function createFakeShareStore(
  storage: Pick<Storage, "getItem" | "setItem"> = inMemoryStorage(),
): FakeShareStore {
  function load(): StoredShares {
    const text = storage.getItem(FAKE_SHARE_STORE_KEY);
    if (text === null) {
      return { nextSnippetId: FIRST_SNIPPET_ID, shares: {} };
    }
    const state = JSON.parse(text) as StoredShares;
    state.shares = Object.fromEntries(
      Object.entries(state.shares ?? {}).filter(
        ([, files]) => typeof files === "object" && files !== null,
      ),
    );
    return state;
  }

  function save(state: StoredShares): void {
    storage.setItem(FAKE_SHARE_STORE_KEY, JSON.stringify(state));
  }

  return {
    create(provider, files) {
      const state = load();
      const locator = FAKE_SHARE_PROVIDERS[provider].create(state);
      state.shares[fakeShareKey(locator)] = { ...files };
      save(state);
      return locator;
    },
    update(locator, files) {
      const state = load();
      const key = shareKey(locator);
      if (key === null || !(key in state.shares)) {
        return false;
      }
      state.shares[key] = { ...files };
      save(state);
      return true;
    },
    delete(locator) {
      const state = load();
      const key = shareKey(locator);
      if (key === null || !(key in state.shares)) {
        return false;
      }
      delete state.shares[key];
      save(state);
      return true;
    },
    read(locator) {
      const key = shareKey(locator);
      return key === null ? null : (load().shares[key] ?? null);
    },
  };
}

export function createFakeShareReaders(store: FakeShareStore): ShareReaders {
  const reader: ShareReader = {
    read(locator): Promise<HostedShare> {
      const envelope = store.read(locator)?.[SHARE_FILE];
      if (envelope === undefined) {
        return Promise.reject(new ShareReadError("notFound"));
      }
      return Promise.resolve({
        envelope,
        readImageFile(file: string): Promise<string> {
          const content = isShareImageFileName(file)
            ? store.read(locator)?.[file]
            : undefined;
          return content === undefined
            ? Promise.reject(new ShareReadError("damaged"))
            : Promise.resolve(content);
        },
      });
    },
  };
  return { github: reader, gitlab: reader };
}

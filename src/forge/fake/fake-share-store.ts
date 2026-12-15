import { toBase64Url } from "../../crypto/base64";
import { secureRandom } from "../../crypto/random";
import { StorageError } from "../errors";
import { SHARE_FILE, isShareImageFileName } from "../share-files";
import { ShareReadError } from "../share-host";
import type {
  HostedShare,
  ShareLocator,
  ShareLocatorOf,
  ShareReader,
  ShareReaders,
} from "../share-host";
import type { ProviderId } from "../provider-id";

export const FAKE_SHARE_STORE_KEY = "__commitNoteFakeShares";

export const DEFAULT_SHARE_PROVIDER: ProviderId = "github";

const FIRST_SNIPPET_ID = 1000;
const NATIVE_SHARE_ID_LENGTH = 64;
const NATIVE_WRITE_SECRET_BYTES = 32;

export interface FakeShareStore {
  create(
    provider: ProviderId,
    files: Readonly<Record<string, string>>,
  ): ShareLocator;
  /** Throws an `Unauthorized` StorageError for a native locator without a write secret. */
  update(locator: ShareLocator, files: Readonly<Record<string, string>>): boolean;
  /** Throws an `Unauthorized` StorageError for a native locator without a write secret. */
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
  readonly [P in ProviderId]: FakeShareProvider<P>;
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
  native: {
    keyOf: (locator) => `cn:${locator.shareId}`,
    create: () => ({
      provider: "native",
      shareId: randomHex(NATIVE_SHARE_ID_LENGTH),
      writeSecret: toBase64Url(secureRandom(NATIVE_WRITE_SECRET_BYTES)),
    }),
  },
};

function writableShareKey(locator: ShareLocator): string {
  // A locator parsed from a share link carries no write secret.
  if (locator.provider === "native" && locator.writeSecret === null) {
    throw new StorageError("Unauthorized");
  }
  return fakeShareKey(locator);
}

function fakeShareKey<P extends ProviderId>(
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
      const key = writableShareKey(locator);
      if (!(key in state.shares)) {
        return false;
      }
      state.shares[key] = { ...files };
      save(state);
      return true;
    },
    delete(locator) {
      const state = load();
      const key = writableShareKey(locator);
      if (!(key in state.shares)) {
        return false;
      }
      delete state.shares[key];
      save(state);
      return true;
    },
    read(locator) {
      return load().shares[fakeShareKey(locator)] ?? null;
    },
  };
}

export function createFakeShareReaders(
  store: FakeShareStore,
  options: { readonly nativeStorage?: boolean } = {},
): ShareReaders {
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
  return {
    github: reader,
    gitlab: reader,
    ...(options.nativeStorage === true ? { native: reader } : {}),
  };
}

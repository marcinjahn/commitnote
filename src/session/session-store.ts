import type { Keyring } from "../crypto/keyring";
import type { RepoCoordinates } from "../forge/repo-coordinates";
import { parseNotesRepoId } from "../forge/native/notes-repo-id";
import { isProviderId } from "../forge/provider-id";
import type { Session } from "./session";

const DB_NAME = "commitnote";
const DB_VERSION = 1;
const STORE_NAME = "session";
const RECORD_KEY = "current";
const RECORD_VERSION = 1;
export const REPO_URL_STORAGE_KEY = "commitnote.repoUrl";
export const PROVIDER_ID_STORAGE_KEY = "commitnote.provider";
export const LEGACY_PROVIDER_ID_STORAGE_KEY = "commitnote.forge";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type StoredKeyring = Omit<Keyring, "authKey"> & {
  readonly authKey?: CryptoKey;
};

interface StoredRecord {
  readonly version: number;
  readonly repoUrl: string | null;
  readonly coordinates: RepoCoordinates;
  readonly accessToken: string;
  readonly keyring: StoredKeyring;
}

export interface SessionStore {
  start(
    session: Session,
    options: { readonly rememberMe: boolean },
  ): Promise<{ readonly remembered: boolean }>;
  loadRememberedSession(): Promise<Session | null>;
  clear(): Promise<void>;
  lastRepoUrl(): string | null;
  lastProviderId(): string | null;
}

function wrapRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function wrapTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(DB_NAME, DB_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function parseCoordinates(value: unknown): RepoCoordinates | null {
  if (typeof value !== "object" || value === null) return null;
  const coordinates = value as Record<string, unknown>;
  if (coordinates.provider === "native") {
    const notesRepoId =
      typeof coordinates.notesRepoId === "string"
        ? parseNotesRepoId(coordinates.notesRepoId)
        : null;
    return notesRepoId === null ? null : { provider: "native", notesRepoId };
  }
  if (typeof coordinates.owner !== "string") return null;
  if (typeof coordinates.repo !== "string") return null;
  // Records written before the provider rename carry the id under `forge`.
  const provider = isProviderId(coordinates.provider)
    ? coordinates.provider
    : coordinates.forge;
  if (provider !== "github" && provider !== "gitlab") return null;
  return { provider, owner: coordinates.owner, repo: coordinates.repo };
}

function parseRecord(value: unknown): StoredRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== RECORD_VERSION) return null;
  if (typeof record.accessToken !== "string") return null;

  const coordinates = parseCoordinates(record.coordinates);
  if (coordinates === null) return null;
  const hasRepoUrl = coordinates.provider !== "native";
  if (hasRepoUrl ? typeof record.repoUrl !== "string" : record.repoUrl !== null) {
    return null;
  }

  const keyring = record.keyring as Record<string, unknown> | null;
  if (typeof keyring !== "object" || keyring === null) return null;
  const keyringFields = [
    "contentKey",
    "nameKey",
    "nameIvKey",
    "keyCheckKey",
  ] as const;
  if (!keyringFields.every((field) => keyring[field] instanceof CryptoKey)) {
    return null;
  }
  if (
    keyring.authKey !== undefined &&
    !(keyring.authKey instanceof CryptoKey)
  ) {
    return null;
  }

  return {
    version: record.version,
    repoUrl: record.repoUrl as string | null,
    coordinates,
    accessToken: record.accessToken,
    keyring: record.keyring as StoredKeyring,
  };
}

function toStoredKeyring({ authKey, ...keys }: Keyring): StoredKeyring {
  return authKey === null ? keys : { ...keys, authKey };
}

function toKeyring(stored: StoredKeyring): Keyring {
  return { ...stored, authKey: stored.authKey ?? null };
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readStorageItem(
  storage: StorageLike | null,
  key: string,
): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function hasLastLoginHint(
  storage: StorageLike | null = defaultStorage(),
): boolean {
  const repoUrl = readStorageItem(storage, REPO_URL_STORAGE_KEY);
  return repoUrl !== null && repoUrl !== "";
}

export function createSessionStore(options?: {
  readonly indexedDB?: IDBFactory;
  readonly storage?: StorageLike;
}): SessionStore {
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  function getFactory(): IDBFactory | null {
    try {
      return options?.indexedDB ?? globalThis.indexedDB ?? null;
    } catch {
      return null;
    }
  }

  function getStorage(): StorageLike | null {
    return options?.storage ?? defaultStorage();
  }

  function getDb(): Promise<IDBDatabase | null> {
    if (dbPromise) return dbPromise;
    const factory = getFactory();
    if (!factory) {
      dbPromise = Promise.resolve(null);
      return dbPromise;
    }
    dbPromise = openDatabase(factory).catch(() => null);
    return dbPromise;
  }

  function readItem(key: string): string | null {
    return readStorageItem(getStorage(), key);
  }

  function writeLastLogin(session: Session): void {
    const storage = getStorage();
    if (!storage) return;
    try {
      if (session.repoUrl === null) {
        storage.removeItem(REPO_URL_STORAGE_KEY);
      } else {
        storage.setItem(REPO_URL_STORAGE_KEY, session.repoUrl);
      }
      storage.setItem(PROVIDER_ID_STORAGE_KEY, session.coordinates.provider);
    } catch {
      // Treated as an unavailable store: the in-memory session still starts.
    }
  }

  async function putRecord(record: StoredRecord): Promise<boolean> {
    const db = await getDb();
    if (!db) return false;
    try {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(record, RECORD_KEY);
      await wrapTransaction(transaction);
      return true;
    } catch {
      return false;
    }
  }

  async function deleteRecord(): Promise<void> {
    const db = await getDb();
    if (!db) return;
    try {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).delete(RECORD_KEY);
      await wrapTransaction(transaction);
    } catch {
      // Treated as an unavailable store.
    }
  }

  async function readRecord(): Promise<unknown> {
    const db = await getDb();
    if (!db) return undefined;
    try {
      const transaction = db.transaction(STORE_NAME, "readonly");
      const store = transaction.objectStore(STORE_NAME);
      return await wrapRequest(store.get(RECORD_KEY));
    } catch {
      return undefined;
    }
  }

  return {
    async start(session, { rememberMe }) {
      writeLastLogin(session);

      if (!rememberMe) {
        await deleteRecord();
        return { remembered: false };
      }

      const record: StoredRecord = {
        version: RECORD_VERSION,
        repoUrl: session.repoUrl,
        coordinates: session.coordinates,
        accessToken: session.accessToken,
        keyring: toStoredKeyring(session.keyring),
      };
      const remembered = await putRecord(record);
      return { remembered };
    },

    async loadRememberedSession() {
      const stored = await readRecord();
      if (stored === undefined) return null;
      const record = parseRecord(stored);
      if (record === null) {
        await deleteRecord();
        return null;
      }

      const session: Session = {
        repoUrl: record.repoUrl,
        coordinates: record.coordinates,
        accessToken: record.accessToken,
        keyring: toKeyring(record.keyring),
      };
      return session;
    },

    async clear() {
      await deleteRecord();
    },

    lastRepoUrl() {
      return readItem(REPO_URL_STORAGE_KEY);
    },

    lastProviderId() {
      return (
        readItem(PROVIDER_ID_STORAGE_KEY) ??
        readItem(LEGACY_PROVIDER_ID_STORAGE_KEY)
      );
    },
  };
}

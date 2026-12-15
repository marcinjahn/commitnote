import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import type { Keyring } from "../crypto/keyring";
import { parseNotesRepoId } from "../forge/native/notes-repo-id";
import type { RepoCoordinates } from "../forge/repo-coordinates";
import {
  LEGACY_PROVIDER_ID_STORAGE_KEY,
  PROVIDER_ID_STORAGE_KEY,
  REPO_URL_STORAGE_KEY,
  createSessionStore,
  hasLastLoginHint,
} from "./session-store";
import type { Session } from "./session";

class MemoryStorage implements Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
> {
  private readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

class ThrowingStorage implements Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
> {
  getItem(): string | null {
    throw new Error("storage unavailable");
  }

  setItem(): void {
    throw new Error("storage unavailable");
  }

  removeItem(): void {
    throw new Error("storage unavailable");
  }
}

class ThrowingIDBFactory {
  open(): IDBOpenDBRequest {
    throw new Error("indexeddb unavailable");
  }
}

async function generateKeyring(): Promise<Keyring> {
  const [contentKey, nameKey, nameIvKey, keyCheckKey, authKey] =
    await Promise.all([
      crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]),
      crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]),
      crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
        "sign",
        "verify",
      ]),
      crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
        "sign",
        "verify",
      ]),
      crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
        "sign",
        "verify",
      ]),
    ]);
  return { contentKey, nameKey, nameIvKey, keyCheckKey, authKey };
}

const coordinates: RepoCoordinates = {
  provider: "github",
  owner: "alice",
  repo: "notes",
};

function putRawRecord(indexedDB: IDBFactory, record: unknown): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("commitnote", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("session");
    };
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction("session", "readwrite");
      transaction.objectStore("session").put(record, "current");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  });
}

async function makeSession(): Promise<Session> {
  return {
    repoUrl: "https://github.com/alice/notes",
    coordinates,
    accessToken: "gh-access-token",
    keyring: await generateKeyring(),
  };
}

describe("createSessionStore", () => {
  let indexedDB: IDBFactory;
  let storage: MemoryStorage;

  beforeEach(() => {
    indexedDB = new IDBFactory();
    storage = new MemoryStorage();
  });

  it("remembers a GitLab session whose owner is a nested group path", async () => {
    const session: Session = {
      ...(await makeSession()),
      repoUrl: "https://gitlab.com/acme/team/notes",
      coordinates: { provider: "gitlab", owner: "acme/team", repo: "notes" },
    };
    await createSessionStore({ indexedDB, storage }).start(session, {
      rememberMe: true,
    });

    const loaded = await createSessionStore({
      indexedDB,
      storage,
    }).loadRememberedSession();

    expect(loaded?.coordinates).toEqual(session.coordinates);
  });

  it("remembers a Native storage session, which has no repo URL", async () => {
    storage.setItem(REPO_URL_STORAGE_KEY, "https://github.com/alice/notes");
    const session: Session = {
      ...(await makeSession()),
      repoUrl: null,
      coordinates: {
        provider: "native",
        notesRepoId: parseNotesRepoId("0123456789abcdefghjkmnpqrstv")!,
      },
    };
    await createSessionStore({ indexedDB, storage }).start(session, {
      rememberMe: true,
    });

    const loaded = await createSessionStore({
      indexedDB,
      storage,
    }).loadRememberedSession();

    expect(loaded?.repoUrl).toBeNull();
    expect(loaded?.coordinates).toEqual(session.coordinates);
    expect(storage.getItem(REPO_URL_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(PROVIDER_ID_STORAGE_KEY)).toBe("native");
  });

  it.each([
    ["a malformed notes repo ID", { provider: "native", notesRepoId: "not-an-id" }],
    ["no notes repo ID", { provider: "native", owner: "alice", repo: "notes" }],
  ])("loads a Native storage record with %s as null", async (_name, coords) => {
    const session = await makeSession();
    await putRawRecord(indexedDB, {
      version: 1,
      repoUrl: null,
      coordinates: coords,
      accessToken: session.accessToken,
      keyring: session.keyring,
    });

    expect(
      await createSessionStore({ indexedDB, storage }).loadRememberedSession(),
    ).toBeNull();
  });

  it("remembers a session across stores when Remember me is on", async () => {
    const session = await makeSession();
    const store = createSessionStore({ indexedDB, storage });

    const result = await store.start(session, { rememberMe: true });
    expect(result).toEqual({ remembered: true });

    const otherStore = createSessionStore({ indexedDB, storage });
    const loaded = await otherStore.loadRememberedSession();

    expect(loaded).not.toBeNull();
    expect(loaded?.repoUrl).toBe(session.repoUrl);
    expect(loaded?.coordinates).toEqual(session.coordinates);
    expect(loaded?.accessToken).toBe(session.accessToken);

    const loadedKeyring = loaded?.keyring;
    expect(loadedKeyring).toBeDefined();
    if (!loadedKeyring) throw new Error("unreachable");

    expect(loadedKeyring.contentKey).toBeInstanceOf(CryptoKey);
    expect(loadedKeyring.contentKey.extractable).toBe(false);
    expect(loadedKeyring.nameKey.extractable).toBe(false);
    expect(loadedKeyring.nameIvKey.extractable).toBe(false);
    expect(loadedKeyring.keyCheckKey.extractable).toBe(false);

    const plaintext = new TextEncoder().encode("hello commitnote");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      session.keyring.contentKey,
      plaintext,
    );
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      loadedKeyring.contentKey,
      ciphertext,
    );
    expect(new Uint8Array(decrypted)).toEqual(plaintext);

    const message = new TextEncoder().encode("commitnote key check v1");
    const signature = await crypto.subtle.sign(
      "HMAC",
      session.keyring.keyCheckKey,
      message,
    );
    const verified = await crypto.subtle.verify(
      "HMAC",
      loadedKeyring.keyCheckKey,
      signature,
      message,
    );
    expect(verified).toBe(true);
  });

  it("does not remember a session when Remember me is off, but keeps the repo URL", async () => {
    const session = await makeSession();
    const store = createSessionStore({ indexedDB, storage });

    const result = await store.start(session, { rememberMe: false });
    expect(result).toEqual({ remembered: false });

    const otherStore = createSessionStore({ indexedDB, storage });
    const loaded = await otherStore.loadRememberedSession();
    expect(loaded).toBeNull();
    expect(otherStore.lastRepoUrl()).toBe(session.repoUrl);
  });

  it("remembers the last used provider even without Remember me", async () => {
    const session = await makeSession();
    const store = createSessionStore({ indexedDB, storage });
    expect(store.lastProviderId()).toBeNull();

    await store.start(session, { rememberMe: false });

    const otherStore = createSessionStore({ indexedDB, storage });
    expect(otherStore.lastProviderId()).toBe("github");
    expect(storage.getItem(PROVIDER_ID_STORAGE_KEY)).toBe("github");
    expect(storage.getItem(LEGACY_PROVIDER_ID_STORAGE_KEY)).toBeNull();
  });

  it("reads the last used provider from the legacy key when the new one is absent", () => {
    storage.setItem(LEGACY_PROVIDER_ID_STORAGE_KEY, "gitlab");

    expect(createSessionStore({ indexedDB, storage }).lastProviderId()).toBe(
      "gitlab",
    );
  });

  it("prefers the new provider key over the legacy one", () => {
    storage.setItem(LEGACY_PROVIDER_ID_STORAGE_KEY, "gitlab");
    storage.setItem(PROVIDER_ID_STORAGE_KEY, "github");

    expect(createSessionStore({ indexedDB, storage }).lastProviderId()).toBe(
      "github",
    );
  });

  it("loads a record stored with the legacy forge coordinates field", async () => {
    const session = await makeSession();
    await putRawRecord(indexedDB, {
      version: 1,
      repoUrl: session.repoUrl,
      coordinates: { forge: "gitlab", owner: "acme/team", repo: "notes" },
      accessToken: session.accessToken,
      keyring: session.keyring,
    });

    const loaded = await createSessionStore({
      indexedDB,
      storage,
    }).loadRememberedSession();

    expect(loaded?.coordinates).toEqual({
      provider: "gitlab",
      owner: "acme/team",
      repo: "notes",
    });
  });

  it("round-trips the auth key of a new session", async () => {
    const session = await makeSession();
    await createSessionStore({ indexedDB, storage }).start(session, {
      rememberMe: true,
    });

    const loaded = await createSessionStore({
      indexedDB,
      storage,
    }).loadRememberedSession();

    expect(loaded?.keyring.authKey).toBeInstanceOf(CryptoKey);
    expect(loaded?.keyring).toEqual(session.keyring);
  });

  it("loads a record written without an auth key as a keyring with authKey null", async () => {
    const session = await makeSession();
    const { authKey: _authKey, ...storedKeys } = session.keyring;
    await putRawRecord(indexedDB, {
      version: 1,
      repoUrl: session.repoUrl,
      coordinates: session.coordinates,
      accessToken: session.accessToken,
      keyring: storedKeys,
    });

    const loaded = await createSessionStore({
      indexedDB,
      storage,
    }).loadRememberedSession();

    expect(loaded?.keyring).toEqual({ ...storedKeys, authKey: null });
  });

  it("rejects a record whose auth key is not a CryptoKey like other malformed records", async () => {
    const session = await makeSession();
    await putRawRecord(indexedDB, {
      version: 1,
      repoUrl: session.repoUrl,
      coordinates: session.coordinates,
      accessToken: session.accessToken,
      keyring: { ...session.keyring, authKey: "not-a-key" },
    });
    const store = createSessionStore({ indexedDB, storage });

    expect(await store.loadRememberedSession()).toBeNull();
    expect(await store.loadRememberedSession()).toBeNull();
  });

  it("removes a previously remembered record when starting again without Remember me", async () => {
    const session = await makeSession();
    const store = createSessionStore({ indexedDB, storage });

    await store.start(session, { rememberMe: true });
    await store.start(session, { rememberMe: false });

    const otherStore = createSessionStore({ indexedDB, storage });
    const loaded = await otherStore.loadRememberedSession();
    expect(loaded).toBeNull();
  });

  it("clears the current session and stored record but keeps the repo URL", async () => {
    const session = await makeSession();
    const store = createSessionStore({ indexedDB, storage });

    await store.start(session, { rememberMe: true });
    await store.clear();

    expect(store.lastRepoUrl()).toBe(session.repoUrl);

    const otherStore = createSessionStore({ indexedDB, storage });
    const loaded = await otherStore.loadRememberedSession();
    expect(loaded).toBeNull();
  });

  it("stores no passphrase field and nothing beyond the decided layout", async () => {
    const session = await makeSession();
    const store = createSessionStore({ indexedDB, storage });
    await store.start(session, { rememberMe: true });

    const rawRecord = await new Promise<unknown>((resolve, reject) => {
      const request = indexedDB.open("commitnote", 1);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction("session", "readonly");
        const getRequest = transaction.objectStore("session").get("current");
        getRequest.onsuccess = () => resolve(getRequest.result);
        getRequest.onerror = () => reject(getRequest.error);
      };
      request.onerror = () => reject(request.error);
    });

    expect(rawRecord).toEqual({
      version: 1,
      repoUrl: session.repoUrl,
      coordinates: session.coordinates,
      accessToken: session.accessToken,
      keyring: session.keyring,
    });
    expect(
      Object.keys(
        (rawRecord as { coordinates: Record<string, unknown> }).coordinates,
      ).sort(),
    ).toEqual(["owner", "provider", "repo"]);
    expect(Object.keys(rawRecord as Record<string, unknown>).sort()).toEqual(
      ["accessToken", "coordinates", "keyring", "repoUrl", "version"].sort(),
    );
    expect(JSON.stringify(rawRecord)).not.toContain("passphrase");
  });

  it("loads a malformed record as null and deletes it", async () => {
    const store = createSessionStore({ indexedDB, storage });

    await putRawRecord(indexedDB, {
      version: 1,
      repoUrl: "https://github.com/alice/notes",
    });

    const loaded = await store.loadRememberedSession();
    expect(loaded).toBeNull();

    const otherStore = createSessionStore({ indexedDB, storage });
    const secondLoad = await otherStore.loadRememberedSession();
    expect(secondLoad).toBeNull();
  });

  it("still starts and clears when storage methods throw", async () => {
    const session = await makeSession();
    const store = createSessionStore({
      indexedDB,
      storage: new ThrowingStorage(),
    });

    const result = await store.start(session, { rememberMe: true });
    expect(result.remembered).toBe(true);
    expect(store.lastRepoUrl()).toBeNull();

    await expect(store.clear()).resolves.toBeUndefined();
  });

  it("still starts and clears when the IDBFactory's open throws", async () => {
    const session = await makeSession();
    const store = createSessionStore({
      indexedDB: new ThrowingIDBFactory() as unknown as IDBFactory,
      storage,
    });

    const result = await store.start(session, { rememberMe: true });
    expect(result).toEqual({ remembered: false });

    await expect(store.clear()).resolves.toBeUndefined();
  });
});

describe("hasLastLoginHint", () => {
  let indexedDB: IDBFactory;
  let storage: MemoryStorage;

  beforeEach(() => {
    indexedDB = new IDBFactory();
    storage = new MemoryStorage();
  });

  it("is true when the last repo URL is stored", () => {
    storage.setItem(REPO_URL_STORAGE_KEY, "https://github.com/alice/notes");

    expect(hasLastLoginHint(storage)).toBe(true);
  });

  it("is false when no repo URL is stored", () => {
    expect(hasLastLoginHint(storage)).toBe(false);
  });

  it("is false when the stored repo URL is empty", () => {
    storage.setItem(REPO_URL_STORAGE_KEY, "");

    expect(hasLastLoginHint(storage)).toBe(false);
  });

  it("is false without a storage", () => {
    expect(hasLastLoginHint(null)).toBe(false);
  });

  it("is false when reading the storage throws", () => {
    expect(hasLastLoginHint(new ThrowingStorage())).toBe(false);
  });

  it.each([true, false])(
    "is true after a login with Remember me %s",
    async (rememberMe) => {
      await createSessionStore({ indexedDB, storage }).start(
        await makeSession(),
        { rememberMe },
      );

      expect(hasLastLoginHint(storage)).toBe(true);
    },
  );
});

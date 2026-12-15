import { describe, expect, it } from "vitest";
import { lastViewStorageKey } from "../app/last-view";
import { cachedTreeStorageKey } from "../blob-cache/cached-tree";
import { removeLocalData, type LocalDataStores } from "./local-data";
import type { StorageLike } from "./session-store";

class MemoryStorage implements StorageLike {
  readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

const REPO_KEY = "native/sample";
const OTHER_REPO_KEY = "native/other";
const DEVICE_WIDE_KEYS = [
  "commitnote.deviceSettings",
  "commitnote.deviceName",
  "commitnote.colorMode",
  "commitnote.sidebarWidth",
  "commitnote.provider",
  "commitnote.repoUrl",
];

function setup(failing: ReadonlySet<keyof LocalDataStores> = new Set()) {
  const calls: string[] = [];
  const storage = new MemoryStorage();
  for (const key of DEVICE_WIDE_KEYS) storage.setItem(key, "kept");
  for (const repoKey of [REPO_KEY, OTHER_REPO_KEY]) {
    storage.setItem(lastViewStorageKey(repoKey), "view");
    storage.setItem(cachedTreeStorageKey(repoKey), "tree");
  }
  const piece = (name: keyof LocalDataStores) => async () => {
    calls.push(name);
    if (failing.has(name)) throw new Error(`${name} failed`);
  };
  const stores: LocalDataStores = {
    rememberedSession: { clear: piece("rememberedSession") },
    blobCache: { deleteAll: piece("blobCache") },
    drafts: { discard: piece("drafts") },
    deviceStorage: storage,
  };
  return { stores, storage, calls };
}

describe("removeLocalData", () => {
  it("clears every piece of the notes repo and keeps device-wide preferences", async () => {
    const { stores, storage, calls } = setup();

    await removeLocalData(stores, REPO_KEY);

    expect(calls.sort()).toEqual(["blobCache", "drafts", "rememberedSession"]);
    expect(storage.getItem(lastViewStorageKey(REPO_KEY))).toBeNull();
    expect(storage.getItem(cachedTreeStorageKey(REPO_KEY))).toBeNull();
    expect(storage.getItem(lastViewStorageKey(OTHER_REPO_KEY))).toBe("view");
    expect(storage.getItem(cachedTreeStorageKey(OTHER_REPO_KEY))).toBe("tree");
    for (const key of DEVICE_WIDE_KEYS) {
      expect(storage.getItem(key)).toBe("kept");
    }
  });

  it("without a notes repo leaves the per-repo entries alone", async () => {
    const { stores, storage, calls } = setup();

    await removeLocalData(stores, null);

    expect(calls.sort()).toEqual(["blobCache", "drafts", "rememberedSession"]);
    expect(storage.getItem(lastViewStorageKey(REPO_KEY))).toBe("view");
    expect(storage.getItem(cachedTreeStorageKey(REPO_KEY))).toBe("tree");
  });

  it("attempts every piece when one fails and rethrows the first failure", async () => {
    const { stores, storage, calls } = setup(
      new Set(["rememberedSession", "drafts"]),
    );

    await expect(removeLocalData(stores, REPO_KEY)).rejects.toThrow(
      "rememberedSession failed",
    );

    expect(calls.sort()).toEqual(["blobCache", "drafts", "rememberedSession"]);
    expect(storage.getItem(lastViewStorageKey(REPO_KEY))).toBeNull();
    expect(storage.getItem(cachedTreeStorageKey(REPO_KEY))).toBeNull();
  });

  it("still removes the remaining pieces when the device storage is unavailable", async () => {
    const { stores, calls } = setup();

    await removeLocalData({ ...stores, deviceStorage: null }, REPO_KEY);

    expect(calls.sort()).toEqual(["blobCache", "drafts", "rememberedSession"]);
  });
});

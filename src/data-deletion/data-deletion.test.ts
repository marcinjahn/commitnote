import { beforeAll, describe, expect, it } from "vitest";
import type { Keyring } from "../crypto/keyring";
import { sharedMemoizedArgon2id } from "../crypto/testing/shared-argon2id";
import { StorageError } from "../forge/errors";
import type { FakeForgeAdapter } from "../forge/fake/fake-forge-adapter";
import { fakeForgeCapabilities } from "../forge/fake/fake-forge-capabilities";
import {
  createFakeShareStore,
  type FakeShareStore,
} from "../forge/fake/fake-share-store";
import { GITLAB_DATA_DELETION } from "../forge/gitlab/gitlab-capabilities";
import type { ProviderCapabilities } from "../forge/provider-capabilities";
import { SHARE_FILE } from "../forge/share-files";
import type { ShareLocator } from "../forge/share-host";
import { appDataDeletion } from "../forge/testing/capability-access";
import { SHARES_PATH } from "../format/v1";
import type { ShareEntry } from "../share/share-index";
import { createSyncEngine, type SyncEngine } from "../sync/sync-engine";
import { WELCOME, pushRemote } from "../sync/testing/engine-harness";
import { createTestClock } from "../sync/testing/test-clock";
import { SAMPLE_NOTES_REPO_PASSPHRASE } from "../testing/sample-notes-repo/sample-source";
import { sampleNotesRepoKeyring } from "../testing/sample-notes-repo/sample-notes-repo-keyring";
import { createSampleNotesRepoAdapter } from "../testing/sample-notes-repo/seed-sample-notes-repo";
import type { ProviderWording } from "../ui/provider-wording";
import {
  createDataDeletion,
  type DataDeletion,
  type DataDeletionDeps,
} from "./data-deletion";

const PROVIDER: ProviderWording = {
  name: "Sample storage",
  loginMethod: "notes-repo-id",
  repositoryLink: false,
};

let keyring: Keyring;

beforeAll(async () => {
  keyring = await sampleNotesRepoKeyring();
});

interface Harness {
  readonly fake: FakeForgeAdapter;
  readonly store: FakeShareStore;
  readonly engine: SyncEngine;
  readonly deletion: DataDeletion;
  readonly locators: readonly ShareLocator[];
  /** Content-creating requests, in order. */
  readonly requests: string[];
}

function shareEntry(index: number, locator: ShareLocator): ShareEntry {
  return {
    id: `share-${index}`,
    locator,
    linkSecret: "secret",
    password: null,
    name: "Welcome",
    label: null,
    sharedAt: "2026-01-01T00:00:00.000Z",
    note: { state: "active", path: WELCOME },
    source: null,
    updatedAt: null,
    autoUpdate: false,
  };
}

async function setup(
  options: {
    readonly shares?: number;
    readonly capabilities?: ProviderCapabilities;
    readonly confirmKeyChange?: () => Promise<boolean>;
    /** What the deletion talks to, when it should differ from the engine's adapter. */
    readonly deletionAdapter?: (fake: FakeForgeAdapter) => DataDeletionDeps["adapter"];
  } = {},
): Promise<Harness> {
  const store = createFakeShareStore();
  const requests: string[] = [];
  const fake = await createSampleNotesRepoAdapter({
    shares: { store, provider: "native" },
    capabilities:
      options.capabilities ?? fakeForgeCapabilities(20, { by: "app" }),
    onContentCreatingRequest: (request) => requests.push(request.operation),
  });
  const locators = Array.from({ length: options.shares ?? 0 }, () =>
    store.create("native", { [SHARE_FILE]: "envelope" }),
  );
  const entries = locators.map((locator, index) =>
    shareEntry(index, locator),
  );
  if (entries.length > 0) {
    // Made on another device, so only the refresh before deleting sees them.
    await pushRemote(
      fake,
      entries.map((entry) => ({ kind: "add-share", entry })),
    );
  }
  const engine = createSyncEngine({
    adapter: fake,
    keyring,
    clock: createTestClock(1_000_000),
    ...(fake.capabilities.dataDeletion.by === "app"
      ? {
          confirmNotesRepoGone: async () =>
            !(await appDataDeletion(fake).notesRepoExists()),
        }
      : {}),
    ...(options.confirmKeyChange === undefined
      ? {}
      : { confirmKeyChange: options.confirmKeyChange }),
  });
  await engine.refresh();
  requests.length = 0;
  const deletion = createDataDeletion({
    engine,
    adapter: options.deletionAdapter?.(fake) ?? fake,
    provider: PROVIDER,
    repository: "notes",
    argon2id: sharedMemoizedArgon2id,
  });
  return { fake, store, engine, deletion, locators, requests };
}

function withNotesRepoDelete(
  fake: FakeForgeAdapter,
  deleteNotesRepo: () => Promise<void>,
): DataDeletionDeps["adapter"] {
  return {
    shareHost: fake.shareHost,
    capabilities: {
      ...fake.capabilities,
      dataDeletion: { ...appDataDeletion(fake), deleteNotesRepo },
    },
  };
}

/** The storage service refuses the write secret of the first share made. */
function refusingFirstShare(fake: FakeForgeAdapter): DataDeletionDeps["adapter"] {
  let refused: ShareLocator | undefined;
  return {
    capabilities: fake.capabilities,
    shareHost: {
      ...fake.shareHost,
      delete: async (locator) => {
        refused ??= locator;
        if (locator === refused) throw new StorageError("Unauthorized");
        return fake.shareHost.delete(locator);
      },
    },
  };
}

function notesRepoExists(h: Harness): Promise<boolean> {
  return appDataDeletion(h.fake).notesRepoExists();
}

function hosted(h: Harness): number {
  return h.locators.filter((locator) => h.store.read(locator) !== null).length;
}

describe("describe", () => {
  it("names the provider for data deletion by the app", async () => {
    const h = await setup();

    expect(h.deletion.describe()).toEqual({
      kind: "byApp",
      provider: PROVIDER,
    });
  });

  it("gives the provider phrases for data deletion by the user", async () => {
    const h = await setup({
      capabilities: fakeForgeCapabilities(20, GITLAB_DATA_DELETION),
    });

    expect(h.deletion.describe()).toEqual({
      kind: "byUser",
      provider: PROVIDER,
      repository: "notes",
      shareNoun: GITLAB_DATA_DELETION.shareNoun,
      repositoryDeleteHint: GITLAB_DATA_DELETION.repositoryDeleteHint,
    });
    await expect(
      h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE),
    ).rejects.toThrow();
  });
});

describe("start", () => {
  it("deletes nothing and sends nothing for a wrong passphrase", async () => {
    const h = await setup({ shares: 1 });
    const reads = h.fake.getHeadCalls;

    expect(await h.deletion.start("not the passphrase")).toEqual({
      kind: "wrongPassphrase",
    });

    expect(h.fake.getHeadCalls).toBe(reads);
    expect(h.requests).toEqual([]);
    expect(await notesRepoExists(h)).toBe(true);
    expect(h.engine.getState().suspended).toBe(false);
  });

  it("deletes nothing when the refresh fails", async () => {
    const h = await setup({ shares: 1 });
    h.fake.failNext("getHead", new StorageError("Network"));

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "refreshFailed",
    });

    expect(h.requests).toEqual([]);
    expect(hosted(h)).toBe(1);
    expect(await notesRepoExists(h)).toBe(true);
  });

  it("deletes every share, made on any device, before the notes repo", async () => {
    const h = await setup({ shares: 2 });

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "deleted",
      sharesLeft: 0,
    });

    expect(h.requests).toEqual([
      "deleteShare",
      "deleteShare",
      "deleteNotesRepo",
    ]);
    expect(hosted(h)).toBe(0);
    expect(await notesRepoExists(h)).toBe(false);
    expect(h.engine.getState().suspended).toBe(true);
    expect(() => h.deletion.cancel()).not.toThrow();
    expect(h.engine.getState().suspended).toBe(true);
    await expect(
      h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE),
    ).rejects.toThrow();
  });

  it("stops when the notes repo was already deleted from another device", async () => {
    const h = await setup();
    h.fake.deleteNotesRepoFromAnotherDevice();

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "stopped",
    });

    expect(h.engine.getState().stopped).toEqual({ kind: "notesRepoGone" });
    expect(h.requests).toEqual([]);
  });

  it("stops while work is still being saved, before anything is deleted", async () => {
    const h = await setup({ shares: 2 });
    h.engine.editNote(WELCOME, "unsaved edit");
    h.fake.failNext("commit", new StorageError("Network"));

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "stillSaving",
    });

    expect(h.requests).not.toContain("deleteShare");
    expect(h.requests).not.toContain("deleteNotesRepo");
    expect(hosted(h)).toBe(2);
    expect(await notesRepoExists(h)).toBe(true);
    expect(h.engine.getState().suspended).toBe(false);
    await expect(h.deletion.continue()).rejects.toThrow();
  });

  it("refuses an overlapping start", async () => {
    const h = await setup();

    const first = h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE);
    await expect(
      h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE),
    ).rejects.toThrow();
    expect(await first).toEqual({ kind: "deleted", sharesLeft: 0 });
  });
});

describe("shares that could not be deleted", () => {
  it("keeps the notes repo after a passing failure, and a retry finishes", async () => {
    let calls = 0;
    const h = await setup({
      shares: 3,
      deletionAdapter: (fake) => ({
        capabilities: fake.capabilities,
        shareHost: {
          ...fake.shareHost,
          delete: async (locator) => {
            calls += 1;
            if (calls === 2) throw new StorageError("Network");
            return fake.shareHost.delete(locator);
          },
        },
      }),
    });

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "sharesUnreachable",
      deleted: 1,
      total: 3,
    });
    expect(await notesRepoExists(h)).toBe(true);
    expect(h.engine.getState().suspended).toBe(false);

    expect(await h.deletion.continue()).toEqual({
      kind: "deleted",
      sharesLeft: 0,
    });
    expect(hosted(h)).toBe(0);
    expect(await notesRepoExists(h)).toBe(false);
  });

  it("offers to delete anyway when a write secret is refused", async () => {
    const h = await setup({ shares: 2, deletionAdapter: refusingFirstShare });

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "sharesUndeletable",
      count: 1,
    });
    expect(await notesRepoExists(h)).toBe(true);
    expect(h.engine.getState().suspended).toBe(false);

    expect(await h.deletion.continue()).toEqual({
      kind: "deleted",
      sharesLeft: 1,
    });
    expect(hosted(h)).toBe(1);
    expect(await notesRepoExists(h)).toBe(false);
  });

  it("offers to delete anyway when the share index cannot be read", async () => {
    const h = await setup();
    await h.fake.pushFromAnotherDevice([
      { kind: "upsert-text", path: SHARES_PATH, text: "unreadable" },
    ]);

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "sharesUndeletable",
      count: null,
    });
    expect(await h.deletion.continue()).toEqual({
      kind: "deleted",
      sharesLeft: null,
    });
  });

  it("allows continuing only right after a step that offers it", async () => {
    const h = await setup({ shares: 1, deletionAdapter: refusingFirstShare });
    await expect(h.deletion.continue()).rejects.toThrow();

    await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE);
    h.deletion.cancel();
    h.deletion.cancel();

    await expect(h.deletion.continue()).rejects.toThrow();
    expect(await notesRepoExists(h)).toBe(true);
    expect(h.engine.getState().suspended).toBe(false);
  });
});

describe("deleting the notes repo", () => {
  it("retries a failed delete, counting the shares already deleted", async () => {
    const h = await setup({ shares: 1 });
    h.fake.failNext("deleteNotesRepo", new StorageError("Server"));

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "notesRepoNotDeleted",
      sharesDeleted: 1,
    });
    expect(await notesRepoExists(h)).toBe(true);
    expect(h.engine.getState().suspended).toBe(false);

    expect(await h.deletion.continue()).toEqual({
      kind: "deleted",
      sharesLeft: 0,
    });
    expect(await notesRepoExists(h)).toBe(false);
  });

  it("reports a storage service that cannot delete notes repos", async () => {
    const h = await setup();
    h.fake.failNext("deleteNotesRepo", new StorageError("NotFound"));

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "unsupported",
      sharesDeleted: 0,
    });

    expect(await notesRepoExists(h)).toBe(true);
    expect(h.engine.getState().suspended).toBe(false);
    await expect(h.deletion.continue()).rejects.toThrow();
  });

  it("keeps the notes repo and reports the shares already deleted for a storage service that cannot delete notes repos", async () => {
    const h = await setup({ shares: 1 });
    h.fake.failNext("deleteNotesRepo", new StorageError("NotFound"));

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "unsupported",
      sharesDeleted: 1,
    });

    expect(hosted(h)).toBe(0);
    expect(await notesRepoExists(h)).toBe(true);
    expect(h.engine.getState().suspended).toBe(false);
  });

  it("counts a notes repo that is gone when the delete finds it as deleted", async () => {
    const h = await setup({
      deletionAdapter: (fake) =>
        withNotesRepoDelete(fake, async () => {
          fake.deleteNotesRepoFromAnotherDevice();
          throw new StorageError("NotFound");
        }),
    });

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "deleted",
      sharesLeft: 0,
    });
  });

  it("stops when the delete is refused because the passphrase changed", async () => {
    const h = await setup({
      confirmKeyChange: async () => true,
      deletionAdapter: (fake) =>
        withNotesRepoDelete(fake, async () => {
          // Another device changed the passphrase just before the delete.
          fake.failNext("getHead", new StorageError("Unauthorized"));
          throw new StorageError("Unauthorized");
        }),
    });

    expect(await h.deletion.start(SAMPLE_NOTES_REPO_PASSPHRASE)).toEqual({
      kind: "stopped",
    });
    expect(h.engine.getState().stopped).toEqual({ kind: "keyChanged" });
    expect(await notesRepoExists(h)).toBe(true);
  });
});

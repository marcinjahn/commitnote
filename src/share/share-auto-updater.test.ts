import { beforeAll, describe, expect, it, vi } from "vitest";
import { argon2idDirect } from "../crypto/argon2";
import type { Keyring } from "../crypto/keyring";
import { StorageError } from "../forge/errors";
import { createFakeShareStore } from "../forge/fake/fake-share-store";
import { SHARE_FILE } from "../forge/share-files";
import { createNoteHistory } from "../history/note-history";
import { createRateBudget } from "../sync/rate-budget";
import { createSyncEngine } from "../sync/sync-engine";
import {
  IDEAS,
  WELCOME,
  pushRemote,
  settle,
} from "../sync/testing/engine-harness";
import { createTestClock } from "../sync/testing/test-clock";
import { sampleNotesRepoKeyring } from "../testing/sample-notes-repo/sample-notes-repo-keyring";
import { createSampleNotesRepoAdapter } from "../testing/sample-notes-repo/seed-sample-notes-repo";
import {
  AUTO_UPDATE_MIN_INTERVAL_MS,
  createShareAutoUpdater,
} from "./share-auto-updater";
import { openShare } from "./share-envelope";
import type { ShareEntry } from "./share-index";
import { createShareService } from "./share-service";

let keyring: Keyring;

beforeAll(async () => {
  keyring = await sampleNotesRepoKeyring();
});

async function setup() {
  const store = createFakeShareStore();
  const fake = await createSampleNotesRepoAdapter({
    shares: { store, provider: "github" },
  });
  const clock = createTestClock(1_000_000);
  const rateBudget = createRateBudget(clock, fake.limits);
  const engine = createSyncEngine({ adapter: fake, keyring, clock, rateBudget });
  await engine.refresh();
  const service = createShareService({
    engine,
    shareHost: fake.shareHost,
    sharing: fake.capabilities.sharing,
    images: {
      read: () => Promise.resolve(null),
      reencode: (payload) => Promise.resolve({ ok: true, payload }),
    },
    noteHistory: createNoteHistory({ adapter: fake, keyring }),
    rateBudget,
    clock,
    argon2id: argon2idDirect,
    linkBase: "https://notes.example/app",
  });
  let updates = 0;
  const update = fake.shareHost.update;
  fake.shareHost.update = (locator, content) => {
    updates++;
    return update(locator, content);
  };

  async function share(
    autoUpdate: boolean,
    path = WELCOME,
  ): Promise<ShareEntry> {
    const result = await service.createShare({ path, password: "", autoUpdate });
    if (!result.ok) throw new Error(`failed: ${result.error.kind}`);
    await settle(engine);
    return result.entry;
  }

  async function published(entry: ShareEntry): Promise<string> {
    const envelope = store.read(entry.locator)?.[SHARE_FILE];
    if (envelope === undefined) throw new Error("not hosted");
    const opened = await openShare(
      envelope,
      entry.linkSecret,
      undefined,
      argon2idDirect,
    );
    return opened.note.markdown;
  }

  async function save(path: typeof WELCOME, content: string): Promise<void> {
    engine.editNote(path, content);
    await engine.flush();
  }

  const updater = createShareAutoUpdater({
    engine,
    shareService: service,
    clock,
  });

  return {
    fake,
    engine,
    service,
    clock,
    updater,
    share,
    published,
    save,
    updateCount: () => updates,
  };
}

type Harness = Awaited<ReturnType<typeof setup>>;

async function expectPublished(
  h: Harness,
  entry: ShareEntry,
  content: string,
): Promise<void> {
  await vi.waitFor(
    async () => {
      expect(await h.published(entry)).toBe(content);
      expect(h.updater.getState().updatingId).toBeNull();
    },
    { timeout: 5_000, interval: 2 },
  );
  await settle(h.engine);
}

async function expectFailure(h: Harness, id: string, kind: string) {
  await vi.waitFor(
    () => {
      expect(h.updater.getState().failures.get(id)?.error.kind).toBe(kind);
    },
    { timeout: 5_000, interval: 2 },
  );
}

describe("share auto updater", () => {
  it("publishes a saved edit to a share with automatic updates on", async () => {
    const h = await setup();
    const entry = await h.share(true);

    await h.save(WELCOME, "# Fresh\n\nnew text");

    await expectPublished(h, entry, "# Fresh\n\nnew text");
    const stored = h.engine.getState().shares?.entries.get(entry.id);
    expect(stored?.updatedAt).not.toBeNull();
    expect(stored?.autoUpdate).toBe(true);
  });

  it("leaves a share with automatic updates off as it was", async () => {
    const h = await setup();
    const auto = await h.share(true, IDEAS);
    const manual = await h.share(false);
    const before = await h.published(manual);

    await h.save(WELCOME, "# Fresh\n\nnew text");
    await h.save(IDEAS, "ideas, edited");

    await expectPublished(h, auto, "ideas, edited");
    expect(await h.published(manual)).toBe(before);
    expect(h.updateCount()).toBe(1);
  });

  it("publishes nothing while the edit is not saved yet", async () => {
    const h = await setup();
    const entry = await h.share(true);
    const before = await h.published(entry);

    h.engine.editNote(WELCOME, "# Fresh\n\nnew text");
    await settle(h.engine);

    expect(h.updateCount()).toBe(0);
    expect(await h.published(entry)).toBe(before);
  });

  it("brings a share up to date when automatic updates are turned on", async () => {
    const h = await setup();
    const entry = await h.share(false);
    await h.save(WELCOME, "# Fresh\n\nnew text");

    expect(h.service.setShareAutoUpdate(entry.id, true)).toEqual({ ok: true });

    await expectPublished(h, entry, "# Fresh\n\nnew text");
  });

  it("stops publishing once automatic updates are turned off", async () => {
    const h = await setup();
    const entry = await h.share(true);
    const before = await h.published(entry);
    h.service.setShareAutoUpdate(entry.id, false);
    await settle(h.engine);

    await h.save(WELCOME, "# Fresh\n\nnew text");
    await settle(h.engine);

    expect(h.updateCount()).toBe(0);
    expect(await h.published(entry)).toBe(before);
  });

  it("publishes an edit saved by another device", async () => {
    const h = await setup();
    const entry = await h.share(true);

    await pushRemote(h.fake, [
      { kind: "update-note", path: WELCOME, content: "from elsewhere" },
    ]);
    await h.engine.refresh();

    await expectPublished(h, entry, "from elsewhere");
  });

  it("spaces out the updates of one share", async () => {
    const h = await setup();
    const entry = await h.share(true);
    await h.save(WELCOME, "first");
    await expectPublished(h, entry, "first");

    await h.save(WELCOME, "second");
    await settle(h.engine);
    expect(await h.published(entry)).toBe("first");

    h.clock.advance(AUTO_UPDATE_MIN_INTERVAL_MS);

    await expectPublished(h, entry, "second");
    expect(h.updateCount()).toBe(2);
  });

  it("retries after a network failure", async () => {
    const h = await setup();
    const entry = await h.share(true);
    h.fake.failNext("updateShare", new StorageError("Network"));

    await h.save(WELCOME, "# Fresh\n\nnew text");

    await expectFailure(h, entry.id, "network");
    expect(h.updater.getState().failures.get(entry.id)?.retrying).toBe(true);

    h.clock.advance(60_000);

    await expectPublished(h, entry, "# Fresh\n\nnew text");
    expect(h.updater.getState().failures.size).toBe(0);
  });

  it("gives up on a share that no longer exists until the note changes again", async () => {
    const h = await setup();
    const entry = await h.share(true);
    h.fake.failNext("updateShare", new StorageError("NotFound"));

    await h.save(WELCOME, "first");

    await expectFailure(h, entry.id, "shareMissing");
    expect(h.updater.getState().failures.get(entry.id)?.retrying).toBe(false);
    h.clock.advance(3_600_000);
    await settle(h.engine);
    expect(h.updateCount()).toBe(1);

    await h.save(WELCOME, "second");

    await expectPublished(h, entry, "second");
    expect(h.updater.getState().failures.size).toBe(0);
  });

  it("forgets a failure when automatic updates are turned off", async () => {
    const h = await setup();
    const entry = await h.share(true);
    h.fake.failNext("updateShare", new StorageError("NotFound"));
    await h.save(WELCOME, "first");
    await expectFailure(h, entry.id, "shareMissing");

    h.service.setShareAutoUpdate(entry.id, false);

    expect(h.updater.getState().failures.size).toBe(0);
  });

  it("publishes nothing after it is disposed", async () => {
    const h = await setup();
    await h.share(true);
    h.updater.dispose();

    await h.save(WELCOME, "# Fresh\n\nnew text");
    await settle(h.engine);

    expect(h.updateCount()).toBe(0);
  });
});

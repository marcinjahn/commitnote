import { describe, expect, it } from "vitest";
import { deriveAuthToken } from "../crypto/auth-token";
import { readDeviceTrailer } from "../changes/device-trailer";
import { decryptImage, encryptImage } from "../crypto/image-cipher";
import { parseRepoConfig, serializeRepoConfig } from "../crypto/repo-config";
import { encryptPath } from "../crypto/name-cipher";
import type { Keyring } from "../crypto/keyring";
import { encryptNote } from "../crypto/note-cipher";
import { StorageError, type StorageErrorKind } from "../forge/errors";
import type { FakeForgeAdapter } from "../forge/fake/fake-forge-adapter";
import type { AdapterCapabilities } from "../forge/provider-capabilities";
import type {
  AtomicCommitSupport,
  CommitFileChange,
  CommitRequest,
  StorageAdapter,
} from "../forge/storage-adapter";
import { gitBlobShaOfBytes } from "../forge/git-blob-sha";
import { GITHUB_WRITE_LIMITS } from "../forge/github/github-adapter";
import { delegateAdapter } from "../forge/fake/delegating-adapter";
import { FakeForgeAdapter as FakeAdapter } from "../forge/fake/fake-forge-adapter";
import { commitFiles, InMemoryGitRepo } from "../forge/fake/in-memory-git-repo";
import {
  CHANGE_PASSPHRASE_SUBJECT,
  IMAGE_INDEX_PATH,
  MAIN_BRANCH,
  REPO_CONFIG_PATH,
  SHARES_PATH,
} from "../format/v1";
import { type ImageId, imageFilePath } from "../images/image-id";
import {
  decryptImageIndex,
  encryptImageIndex,
  type ImageRecord,
} from "../images/image-index";
import { decryptShareIndex, encryptShareIndex } from "../share/share-index";
import { createRateBudget } from "../sync/rate-budget";
import { createSyncEngine, type SyncEngine } from "../sync/sync-engine";
import { createTestClock } from "../sync/testing/test-clock";
import {
  commitPassphraseChange,
  MAX_BUDGET_WAIT_MS,
  preparePassphraseChange,
  settlePassphraseChange,
  type PassphraseChangeDeps,
  type PassphraseChangeStep,
} from "./change-passphrase";
import { fastArgon2id } from "../crypto/testing/test-keyring";
import {
  createRekeyFixture,
  createRekeyFixtureFiles,
  decryptTree,
  FIXTURE_NOTES,
  fixtureImages,
  IMAGE_PAYLOAD,
  keyringFor,
  keyStateOf,
  NEW_PASSPHRASE,
  OLD_PASSPHRASE,
  OWNED_IMAGE_ID,
  readTree,
  type RekeyFixture,
} from "./testing/rekey-fixture";

type Operation = "getHead" | "listTree" | "readBlob" | "commit";

/** Per call: throw before it runs, or (commit only) run it and then throw. */
type Injection = (
  operation: Operation,
  call: number,
) => { readonly when: "before" | "after"; readonly error: StorageError } | null;

function afterSetup(
  support: AtomicCommitSupport,
): AdapterCapabilities["atomicCommits"] {
  return {
    kind: "afterSetup",
    support: async () => support,
    enable: async () => support,
    sweepAbandoned: async () => {},
  };
}

/** Wraps `fake` in a forge that can neither pre-upload blobs nor replace history. */
function instrument(
  fake: FakeForgeAdapter,
  options?: {
    readonly inject?: Injection;
    readonly support?: AtomicCommitSupport;
  },
): StorageAdapter & { calls: () => number } {
  let calls = 0;
  async function run<T>(operation: Operation, action: () => Promise<T>) {
    calls++;
    const injected = options?.inject?.(operation, calls) ?? null;
    if (injected?.when === "before") throw injected.error;
    const result = await action();
    if (injected?.when === "after") throw injected.error;
    return result;
  }
  return {
    calls: () => calls,
    ...delegateAdapter(fake, {
      getHead: () => run("getHead", () => fake.getHead()),
      listTree: (sha) => run("listTree", () => fake.listTree(sha)),
      readBlob: (sha) => run("readBlob", () => fake.readBlob(sha)),
      commit: (request) => run("commit", () => fake.commit(request)),
      capabilities: {
        historyRemoval: { supported: false },
        blobPreUpload: { supported: false },
        ...(options?.support === undefined
          ? {}
          : { atomicCommits: afterSetup(options.support) }),
      },
    }),
  };
}

interface Harness {
  readonly fixture: RekeyFixture;
  readonly engine: SyncEngine;
  readonly deps: PassphraseChangeDeps;
  readonly clock: ReturnType<typeof createTestClock>;
  readonly before: Map<string, string>;
}

async function setup(options?: {
  readonly fixture?: RekeyFixture;
  readonly adapter?: (fake: FakeForgeAdapter) => StorageAdapter;
}): Promise<Harness> {
  const fixture = options?.fixture ?? (await createRekeyFixture());
  const clock = createTestClock(1_000_000);
  const engine = createSyncEngine({
    adapter: fixture.adapter,
    keyring: fixture.oldKeyring,
    clock,
  });
  await engine.refresh();
  const adapter = options?.adapter?.(fixture.adapter) ?? fixture.adapter;
  const deps: PassphraseChangeDeps = {
    adapter,
    engine,
    rateBudget: createRateBudget(clock, adapter.limits),
    clock,
    argon2id: fastArgon2id,
    sleep: async () => {},
  };
  const before = await decryptTree(
    (await readTree(fixture.adapter)).files,
    fixture.oldKeyring,
  );
  return { fixture, engine, deps, clock, before };
}

const INPUT = {
  currentPassphrase: OLD_PASSPHRASE,
  newPassphrase: NEW_PASSPHRASE,
};

async function changePassphrase(h: Harness) {
  const prepared = await preparePassphraseChange(h.deps, INPUT);
  if (!prepared.ok) return prepared;
  return commitPassphraseChange(h.deps, prepared.prepared);
}

async function expectUnchanged(h: Harness): Promise<void> {
  const { head, files } = await readTree(h.fixture.adapter);
  expect(head).toBe(h.fixture.head);
  expect(await decryptTree(files, h.fixture.oldKeyring)).toEqual(h.before);
  expect(h.engine.getState().suspended).toBe(false);
}

async function fixtureWithSettings(settings: unknown): Promise<RekeyFixture> {
  const { files, keyring, configText } = await createRekeyFixtureFiles();
  const parsed = parseRepoConfig(configText);
  if (parsed.kind !== "valid") throw new Error("invalid config");
  const withSettings = serializeRepoConfig({ ...parsed.config, settings });
  const repo = new InMemoryGitRepo();
  const head = await commitFiles(repo, {
    parent: null,
    files: { ...files, [REPO_CONFIG_PATH]: withSettings },
    message: "seed",
    branch: MAIN_BRANCH,
  });
  return {
    adapter: new FakeAdapter({ repo }),
    oldKeyring: keyring,
    configText: withSettings,
    head,
  };
}

async function newConfigText(h: Harness): Promise<string> {
  const result = await changePassphrase(h);
  if (!result.ok) throw new Error(result.failure.kind);
  const { files } = await readTree(h.fixture.adapter);
  return files.get(REPO_CONFIG_PATH)!;
}

describe("changing the passphrase keeps settings", () => {
  it("carries the settings object, unknown keys included, into the new config.json", async () => {
    const settings = { theme: "dark", futureKey: { nested: [1, "two", null] } };
    const h = await setup({ fixture: await fixtureWithSettings(settings) });

    const text = await newConfigText(h);

    const parsed = parseRepoConfig(text);
    if (parsed.kind !== "valid") throw new Error("invalid config");
    expect(parsed.config.settings).toEqual(settings);
    await expect(keyringFor(NEW_PASSPHRASE, text)).resolves.toBeDefined();
    const files = (await readTree(h.fixture.adapter)).files;
    expect(
      await keyStateOf(
        files,
        h.fixture.oldKeyring,
        await keyringFor(NEW_PASSPHRASE, text),
      ),
    ).toBe("new");
  });

  it("carries a settings value that is not an object unchanged", async () => {
    const h = await setup({ fixture: await fixtureWithSettings("oops") });

    const text = await newConfigText(h);

    const parsed = parseRepoConfig(text);
    if (parsed.kind !== "valid") throw new Error("invalid config");
    expect(parsed.config.settings).toBe("oops");
  });

  it("writes no settings key when the repo has none", async () => {
    const h = await setup();

    const text = await newConfigText(h);

    expect(text).not.toContain('"settings"');
  });
});

describe("changing the passphrase", () => {
  it("re-encrypts everything in one commit on top of the head", async () => {
    const h = await setup();
    const steps: PassphraseChangeStep["kind"][] = [];

    const prepared = await preparePassphraseChange(h.deps, INPUT, (step) =>
      steps.push(step.kind),
    );
    if (!prepared.ok) throw new Error(prepared.failure.kind);
    const result = await commitPassphraseChange(
      h.deps,
      prepared.prepared,
      (step) => steps.push(step.kind),
    );
    if (!result.ok) throw new Error(result.failure.kind);

    const { head, files } = await readTree(h.fixture.adapter);
    const commit = h.fixture.adapter.repo.getCommit(head)!;
    expect(commit.parent).toBe(h.fixture.head);
    expect(commit.message.split("\n")[0]).toBe(CHANGE_PASSPHRASE_SUBJECT);
    expect(await keyStateOf(files, h.fixture.oldKeyring, result.keyring)).toBe(
      "new",
    );
    expect(await decryptTree(files, result.keyring)).toEqual(h.before);
    expect(new Set(steps)).toEqual(
      new Set([
        "saving",
        "checkingPassphrase",
        "derivingKeys",
        "reading",
        "encrypting",
        "verifying",
        "uploading",
      ]),
    );
  });

  it("carries the new public parameters and auth token on the commit", async () => {
    const commits: CommitRequest[] = [];
    const h = await setup({
      adapter: (fake) =>
        delegateAdapter(fake, {
          commit: (request) => {
            commits.push(request);
            return fake.commit(request);
          },
        }),
    });

    const result = await changePassphrase(h);
    if (!result.ok) throw new Error(result.failure.kind);

    const { files } = await readTree(h.fixture.adapter);
    expect(commits).toHaveLength(1);
    expect(commits[0].credentials).toEqual({
      publicParameters: files.get(REPO_CONFIG_PATH),
      authToken: await deriveAuthToken(result.keyring.authKey!),
    });
  });

  it("clears the shared versions of the share index and keeps it readable with the new key", async () => {
    const fixture = await createRekeyFixture({
      extraFiles: async (keyring) => ({
        [SHARES_PATH]: await encryptShareIndex(keyring, {
          writable: true,
          entries: new Map([
            [
              "a",
              {
                id: "a",
                locator: { provider: "gitlab", snippetId: "1" },
                linkSecret: "secret",
                password: null,
                name: "Welcome",
                label: null,
                sharedAt: "2026-02-01T00:00:00.000Z",
                note: { state: "active", path: ["Welcome"] },
                source: { commit: "c", storedPath: "p", blobSha: "b" },
                updatedAt: null,
                autoUpdate: false,
              },
            ],
          ]),
        }),
      }),
    });
    const h = await setup({ fixture });

    const result = await changePassphrase(h);
    if (!result.ok) throw new Error(result.failure.kind);

    const { files } = await readTree(h.fixture.adapter);
    const shares = await decryptShareIndex(
      result.keyring,
      files.get(SHARES_PATH)!,
    );
    expect(shares.writable).toBe(true);
    expect([...shares.entries.values()]).toMatchObject([
      { id: "a", name: "Welcome", source: null },
    ]);
  });

  it("re-encrypts every image and the image index under the new key", async () => {
    const h = await setup({
      fixture: await createRekeyFixture({ extraFiles: fixtureImages }),
    });

    const prepared = await preparePassphraseChange(h.deps, INPUT);
    if (!prepared.ok) throw new Error(prepared.failure.kind);
    expect(prepared.prepared.summary.images).toBe(1);
    const result = await commitPassphraseChange(h.deps, prepared.prepared);
    if (!result.ok) throw new Error(result.failure.kind);

    expect(result.check).toBe("matched");
    const { files, images } = await readTree(h.fixture.adapter);
    expect([...images.keys()]).toEqual([imageFilePath(OWNED_IMAGE_ID)]);
    for (const [path, envelope] of images) {
      expect(
        await decryptImage(result.keyring, path.split("/").at(-1)!, envelope),
      ).toEqual(IMAGE_PAYLOAD);
    }
    expect(
      await keyStateOf(files, h.fixture.oldKeyring, result.keyring, images),
    ).toBe("new");
    const index = await decryptImageIndex(
      result.keyring,
      files.get(IMAGE_INDEX_PATH)!,
    );
    expect(index).toMatchObject({ writable: true, tombstones: new Map() });
    expect([...index.images.keys()]).toEqual([OWNED_IMAGE_ID]);
  });

  it("re-encrypts images as plain bytes changes when the forge cannot create blobs", async () => {
    let committed: readonly CommitFileChange[] = [];
    const h = await setup({
      fixture: await createRekeyFixture({ extraFiles: fixtureImages }),
      adapter: (fake) =>
        delegateAdapter(fake, {
          capabilities: { blobPreUpload: { supported: false } },
          commit: (request) => {
            committed = request.changes;
            return fake.commit(request);
          },
        }),
    });

    const result = await changePassphrase(h);
    if (!result.ok) throw new Error(result.failure.kind);

    expect(result.check).toBe("matched");
    expect(
      committed.filter(
        (change) => change.path === imageFilePath(OWNED_IMAGE_ID),
      ),
    ).toMatchObject([{ kind: "upsert-bytes" }]);
    const { images } = await readTree(h.fixture.adapter);
    expect(
      await decryptImage(
        result.keyring,
        OWNED_IMAGE_ID,
        images.get(imageFilePath(OWNED_IMAGE_ID))!,
      ),
    ).toEqual(IMAGE_PAYLOAD);
  });

  it("stamps the commit with the device name, readable only with the new keyring", async () => {
    const h = await setup();
    const result = await changePassphrase({
      ...h,
      deps: { ...h.deps, deviceName: () => "Desk laptop" },
    });
    if (!result.ok) throw new Error(result.failure.kind);

    const { head } = await readTree(h.fixture.adapter);
    const message = h.fixture.adapter.repo.getCommit(head)!.message;
    expect(message).not.toContain("Desk laptop");
    expect(await readDeviceTrailer(message, result.keyring.contentKey)).toBe(
      "Desk laptop",
    );
    expect(
      await readDeviceTrailer(message, h.fixture.oldKeyring.contentKey),
    ).toBeNull();
  });

  it("keeps the engine suspended between preparing and committing", async () => {
    const h = await setup();

    const prepared = await preparePassphraseChange(h.deps, INPUT);

    expect(prepared.ok).toBe(true);
    expect(h.engine.getState().suspended).toBe(true);
    h.engine.editNote(["Welcome"], "typed while the change is reviewed");
    expect(h.engine.getState().pending).toEqual([]);
  });

  it("leaves a repo that a new engine opens with the new key", async () => {
    const h = await setup();
    const result = await changePassphrase(h);
    if (!result.ok) throw new Error(result.failure.kind);

    const engine = createSyncEngine({
      adapter: h.fixture.adapter,
      keyring: result.keyring,
      clock: h.clock,
    });
    await engine.refresh();

    expect(engine.getState().stopped).toBeNull();
    const names = engine
      .getState()
      .workingTree!.root.children.map((child) => child.name);
    expect(names).toEqual(expect.arrayContaining(["Projects", "Welcome"]));
    await engine.openNote(["Welcome"]);
    expect(engine.getState().openNote).toMatchObject({
      kind: "loaded",
      content: FIXTURE_NOTES.Welcome,
    });
    expect(engine.getState().visibleTrash).toHaveLength(1);
  });

  it("refuses a wrong current passphrase and changes nothing", async () => {
    const h = await setup();

    const result = await preparePassphraseChange(h.deps, {
      currentPassphrase: "not it",
      newPassphrase: NEW_PASSPHRASE,
    });

    expect(result).toEqual({ ok: false, failure: { kind: "wrongPassphrase" } });
    await expectUnchanged(h);
  });

  it("refuses an empty or unchanged new passphrase", async () => {
    const h = await setup();

    expect(
      await preparePassphraseChange(h.deps, {
        currentPassphrase: OLD_PASSPHRASE,
        newPassphrase: "  ",
      }),
    ).toEqual({ ok: false, failure: { kind: "emptyPassphrase" } });
    expect(
      await preparePassphraseChange(h.deps, {
        currentPassphrase: OLD_PASSPHRASE,
        newPassphrase: OLD_PASSPHRASE,
      }),
    ).toEqual({ ok: false, failure: { kind: "samePassphrase" } });
    await expectUnchanged(h);
  });

  it("saves pending edits first", async () => {
    const h = await setup();
    h.engine.editNote(["Welcome"], "edited before the change");

    const result = await changePassphrase(h);
    if (!result.ok) throw new Error(result.failure.kind);

    const files = (await readTree(h.fixture.adapter)).files;
    expect((await decryptTree(files, result.keyring)).get("Welcome")).toBe(
      "edited before the change",
    );
  });

  it("refuses while edits can't be saved", async () => {
    const h = await setup();
    h.fixture.adapter.failNext("commit", new StorageError("Server"));
    h.engine.editNote(["Welcome"], "unsaved");

    const result = await preparePassphraseChange(h.deps, INPUT);

    expect(result).toEqual({
      ok: false,
      failure: { kind: "unsaved", count: 1 },
    });
    expect(h.engine.getState().suspended).toBe(false);
  });

  it("refuses when the notes changed on another device since the last refresh", async () => {
    const h = await setup();
    await pushFromOtherDevice(h);
    const head = await h.fixture.adapter.getHead();

    const result = await preparePassphraseChange(h.deps, INPUT);

    expect(result).toEqual({
      ok: false,
      failure: { kind: "changedElsewhere" },
    });
    expect(await h.fixture.adapter.getHead()).toBe(head);
    expect(h.engine.getState().suspended).toBe(false);
  });

  it("commits nothing when another device saved after preparing", async () => {
    const h = await setup();
    const prepared = await preparePassphraseChange(h.deps, INPUT);
    if (!prepared.ok) throw new Error(prepared.failure.kind);
    const theirs = await pushFromOtherDevice(h);

    const result = await commitPassphraseChange(h.deps, prepared.prepared);

    expect(result).toEqual({
      ok: false,
      failure: { kind: "changedElsewhere" },
    });
    const { head, files } = await readTree(h.fixture.adapter);
    expect(head).toBe(theirs);
    expect(
      await keyStateOf(files, h.fixture.oldKeyring, prepared.prepared.keyring),
    ).toBe("old");
    expect(h.engine.getState().suspended).toBe(false);
  });

  it("stops before reading anything when atomic commits need a setting change", async () => {
    let instrumented: ReturnType<typeof instrument> | undefined;
    const h = await setup({
      adapter: (fake) =>
        (instrumented = instrument(fake, {
          support: { kind: "needsSetup", canConfigure: true },
        })),
    });

    const result = await preparePassphraseChange(h.deps, INPUT);

    expect(result).toEqual({
      ok: false,
      failure: { kind: "needsSetup", canConfigure: true },
    });
    expect(instrumented!.calls()).toBe(0);
    await expectUnchanged(h);
  });

  it("refuses a note whose body can't be decrypted", async () => {
    const fixture = await createRekeyFixture({
      extraFiles: async (keyring) => ({
        [await encryptPath(keyring, ["Broken"])]: "v1:broken",
      }),
    });
    const h = await setup({ fixture });

    const result = await preparePassphraseChange(h.deps, INPUT);

    expect(result).toEqual({
      ok: false,
      failure: { kind: "undecryptableNote" },
    });
    await expectUnchanged(h);
  });

  it("reports a change that landed although the response was lost", async () => {
    let lost = false;
    const h = await setup({
      adapter: (fake) =>
        instrument(fake, {
          inject: (operation) => {
            if (operation !== "commit" || lost) return null;
            lost = true;
            return { when: "after", error: new StorageError("Network") };
          },
        }),
    });

    const result = await changePassphrase(h);

    expect(result.ok).toBe(true);
    const files = (await readTree(h.fixture.adapter)).files;
    if (!result.ok) return;
    expect(await keyStateOf(files, h.fixture.oldKeyring, result.keyring)).toBe(
      "new",
    );
  });

  it("reports a change that landed although the commit failed afterwards", async () => {
    let failed = false;
    const h = await setup({
      adapter: (fake) =>
        instrument(fake, {
          inject: (operation) => {
            if (operation !== "commit" || failed) return null;
            failed = true;
            return { when: "after", error: new StorageError("Server") };
          },
        }),
    });

    const result = await changePassphrase(h);

    expect(result).toMatchObject({ ok: true, check: "matched" });
  });

  it("resumes at once when the commit failed and main is known to be untouched", async () => {
    const h = await setup({
      adapter: (fake) =>
        instrument(fake, {
          inject: (operation) =>
            operation === "commit"
              ? {
                  when: "before",
                  error: new StorageError("Network", { mainUnchanged: true }),
                }
              : null,
        }),
    });

    const result = await changePassphrase(h);

    expect(result).toEqual({
      ok: false,
      failure: { kind: "storage", error: { kind: "network" } },
    });
    await expectUnchanged(h);
  });

  describe("with an outcome that can't be determined", () => {
    async function unsettled() {
      let failing = true;
      let committing = false;
      const h = await setup({
        adapter: (fake) =>
          instrument(fake, {
            inject: (operation) =>
              failing && operation !== "listTree" && operation !== "readBlob"
                ? operation === "commit"
                  ? { when: "before", error: new StorageError("Network") }
                  : operation === "getHead" && committing
                    ? { when: "before", error: new StorageError("Network") }
                    : null
                : null,
          }),
      });
      const prepared = await preparePassphraseChange(h.deps, INPUT);
      if (!prepared.ok) throw new Error(prepared.failure.kind);
      committing = true;
      const result = await commitPassphraseChange(h.deps, prepared.prepared);
      failing = false;
      return { h, prepared: prepared.prepared, result };
    }

    it("keeps the engine suspended so nothing is written with the old key", async () => {
      const { h, result } = await unsettled();

      expect(result).toEqual({
        ok: false,
        failure: { kind: "outcomeUnknown" },
        unsettled: true,
      });
      expect(h.engine.getState().suspended).toBe(true);
      h.engine.editNote(["Welcome"], "typed meanwhile");
      expect(h.engine.getState().pending).toEqual([]);
    });

    it("settles as changed once the commit shows up on main", async () => {
      const { h, prepared } = await unsettled();
      await h.fixture.adapter.commit({
        parent: prepared.parent,
        changes: prepared.changes,
        message: "landed late",
      });

      const result = await settlePassphraseChange(h.deps, prepared);

      expect(result).toMatchObject({ ok: true, check: "matched" });
    });

    it("settles as unchanged and resumes once main moved on without it", async () => {
      const { h, prepared } = await unsettled();
      await pushFromOtherDevice(h);

      const result = await settlePassphraseChange(h.deps, prepared);

      expect(result).toEqual({
        ok: false,
        failure: { kind: "changedElsewhere" },
      });
      expect(h.engine.getState().suspended).toBe(false);
    });
  });

  it("reports main holding other files than the verified ones", async () => {
    const h = await setup({
      adapter: (fake) => ({
        ...instrument(fake),
        commit: (request) =>
          fake.commit({
            ...request,
            changes: request.changes.filter(
              (change) =>
                change.path !== "README.md" && change.kind !== "delete",
            ),
          }),
      }),
    });

    const result = await changePassphrase(h);

    expect(result).toMatchObject({ ok: true, check: "mismatch" });
  });

  it("does not commit when the rate budget would make it wait too long", async () => {
    const h = await setup();
    const prepared = await preparePassphraseChange(h.deps, INPUT);
    if (!prepared.ok) throw new Error(prepared.failure.kind);
    const budget = createRateBudget(h.clock, { perMinute: 1, perHour: 1 });
    budget.record();

    const result = await commitPassphraseChange(
      { ...h.deps, rateBudget: budget },
      prepared.prepared,
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.kind).toBe("rateBudget");
    expect(MAX_BUDGET_WAIT_MS).toBeLessThan(3_600_000);
    await expectUnchanged(h);
  });

  it("stops an old-key device with pending edits instead of letting it write", async () => {
    const h = await setup();
    const stale = createSyncEngine({
      adapter: h.fixture.adapter,
      keyring: h.fixture.oldKeyring,
      clock: h.clock,
    });
    await stale.refresh();
    stale.editNote(["Welcome"], "typed on the stale device");

    const result = await changePassphrase(h);
    if (!result.ok) throw new Error(result.failure.kind);
    const changedHead = await h.fixture.adapter.getHead();
    await stale.flush();
    await stale.refresh();

    expect(stale.getState().stopped).toEqual({ kind: "keyChanged" });
    expect(stale.getState().syncStates.unsavedCount).toBe(1);
    const { head, files } = await readTree(h.fixture.adapter);
    expect(head).toBe(changedHead);
    expect(await keyStateOf(files, h.fixture.oldKeyring, result.keyring)).toBe(
      "new",
    );
  });
});

describe("changing the passphrase and removing the history", () => {
  const REMOVING = { ...INPUT, removeHistory: true };

  async function changeAndRemove(
    h: Harness,
    onStep?: (step: PassphraseChangeStep) => void,
  ) {
    const prepared = await preparePassphraseChange(h.deps, REMOVING, onStep);
    if (!prepared.ok) throw new Error(prepared.failure.kind);
    return commitPassphraseChange(h.deps, prepared.prepared, onStep);
  }

  async function expectOnNewKey(h: Harness, keyring: Keyring): Promise<void> {
    const { files } = await readTree(h.fixture.adapter);
    expect(await keyStateOf(files, h.fixture.oldKeyring, keyring)).toBe("new");
    expect(await decryptTree(files, keyring)).toEqual(h.before);
  }

  it("leaves main as one parentless commit of the re-encrypted notes", async () => {
    const h = await setup();
    const steps: PassphraseChangeStep["kind"][] = [];

    const result = await changeAndRemove(h, (step) => steps.push(step.kind));

    if (!result.ok) throw new Error(result.failure.kind);
    expect(result).toMatchObject({ history: "removed", check: "matched" });
    const commit = h.fixture.adapter.repo.getCommit(
      await h.fixture.adapter.getHead(),
    )!;
    expect(commit.parent).toBeNull();
    expect(commit.message.split("\n")[0]).toBe(CHANGE_PASSPHRASE_SUBJECT);
    await expectOnNewKey(h, result.keyring);
    expect(steps).toContain("removingHistory");
  });

  it("stops an old-key device, which can't write onto the new history", async () => {
    const h = await setup();
    const stale = createSyncEngine({
      adapter: h.fixture.adapter,
      keyring: h.fixture.oldKeyring,
      clock: h.clock,
    });
    await stale.refresh();
    stale.editNote(["Welcome"], "typed on the stale device");

    const result = await changeAndRemove(h);
    if (!result.ok) throw new Error(result.failure.kind);
    const replacedHead = await h.fixture.adapter.getHead();
    await stale.flush();
    await stale.refresh();

    expect(stale.getState().stopped).toEqual({ kind: "keyChanged" });
    expect(await h.fixture.adapter.getHead()).toBe(replacedHead);
  });

  it("keeps the history when not asked to remove it", async () => {
    const h = await setup();

    const result = await changePassphrase(h);

    expect(result).toMatchObject({ ok: true, history: "kept" });
    const head = await h.fixture.adapter.getHead();
    expect(h.fixture.adapter.repo.getCommit(head)!.parent).toBe(h.fixture.head);
  });

  it("keeps the history when the forge can't replace it", async () => {
    const h = await setup({ adapter: (fake) => instrument(fake) });

    const prepared = await preparePassphraseChange(h.deps, REMOVING);
    if (!prepared.ok) throw new Error(prepared.failure.kind);
    expect(prepared.prepared.removeHistory).toBe(false);
    const result = await commitPassphraseChange(h.deps, prepared.prepared);

    expect(result).toMatchObject({ ok: true, history: "kept" });
  });

  for (const failure of [new StorageError("Server"), "stale"] as const) {
    const name = failure === "stale" ? "main moved on" : "the forge fails";
    it(`reports the passphrase changed but the history kept when ${name}`, async () => {
      const h = await setup();
      h.fixture.adapter.failNext("replaceHistory", failure);

      const result = await changeAndRemove(h);

      if (!result.ok) throw new Error(result.failure.kind);
      expect(result).toMatchObject({ history: "notRemoved", check: "matched" });
      const head = await h.fixture.adapter.getHead();
      expect(h.fixture.adapter.repo.getCommit(head)!.parent).toBe(
        h.fixture.head,
      );
      await expectOnNewKey(h, result.keyring);
    });
  }

  it("removes the history once an unsettled change turns out to have landed", async () => {
    let lost = false;
    let settling = false;
    const h = await setup({
      adapter: (fake) => {
        const instrumented = instrument(fake, {
          inject: (operation) => {
            if (operation === "commit" && !lost) {
              lost = true;
              return { when: "after", error: new StorageError("Network") };
            }
            return operation === "getHead" && lost && !settling
              ? { when: "before", error: new StorageError("Network") }
              : null;
          },
        });
        return {
          ...instrumented,
          capabilities: {
            ...instrumented.capabilities,
            historyRemoval: fake.capabilities.historyRemoval,
          },
        };
      },
    });
    const prepared = await preparePassphraseChange(h.deps, REMOVING);
    if (!prepared.ok) throw new Error(prepared.failure.kind);

    const first = await commitPassphraseChange(h.deps, prepared.prepared);
    expect(first).toMatchObject({ ok: false, unsettled: true });
    settling = true;
    const settled = await settlePassphraseChange(h.deps, prepared.prepared);

    if (!settled.ok) throw new Error(settled.failure.kind);
    expect(settled.history).toBe("removed");
    const head = await h.fixture.adapter.getHead();
    expect(h.fixture.adapter.repo.getCommit(head)!.parent).toBeNull();
  });
});

async function pushFromOtherDevice(h: Harness): Promise<string> {
  return h.fixture.adapter.pushFromAnotherDevice([
    {
      kind: "upsert-text",
      path: await encryptPath(h.fixture.oldKeyring, ["Welcome"]),
      text: await encryptNote(h.fixture.oldKeyring, "from another device"),
    },
  ]);
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomNotes(random: () => number): Record<string, string> {
  const folders = ["", "A/", "A/B/", "C/"];
  const notes: Record<string, string> = {};
  const count = 1 + Math.floor(random() * 6);
  for (let i = 0; i < count; i++) {
    const folder = folders[Math.floor(random() * folders.length)];
    notes[`${folder}Note ${i}`] = `body ${i} ${random().toString(36)}`;
  }
  return notes;
}

const ERROR_KINDS: readonly StorageErrorKind[] = [
  "Network",
  "Server",
  "RateLimited",
  "NotFound",
  "Unauthorized",
];

describe("changing the passphrase with a failure at any forge call", () => {
  for (const seed of [1, 2, 3]) {
    it(`leaves the repo entirely on one key (seed ${seed})`, async () => {
      const random = seededRandom(seed);
      const notes = randomNotes(random);

      let total = 0;
      {
        let counter: ReturnType<typeof instrument> | undefined;
        const h = await setup({
          fixture: await createRekeyFixture({ notes }),
          adapter: (fake) => (counter = instrument(fake)),
        });
        const result = await changePassphrase(h);
        expect(result.ok).toBe(true);
        total = counter!.calls();
      }
      expect(total).toBeGreaterThan(3);

      for (let k = 1; k <= total; k++) {
        const kind = ERROR_KINDS[Math.floor(random() * ERROR_KINDS.length)];
        const afterCommit = random() < 0.5;
        const h = await setup({
          fixture: await createRekeyFixture({ notes }),
          adapter: (fake) =>
            instrument(fake, {
              inject: (operation, call) => {
                if (call !== k) return null;
                const error = new StorageError(
                  operation === "commit" && afterCommit ? "Network" : kind,
                  { retryAfterMs: 1 },
                );
                return {
                  when:
                    operation === "commit" && afterCommit ? "after" : "before",
                  error,
                };
              },
            }),
        });

        const prepared = await preparePassphraseChange(h.deps, INPUT);
        const result = prepared.ok
          ? await commitPassphraseChange(h.deps, prepared.prepared)
          : prepared;

        const { head, files } = await readTree(h.fixture.adapter);
        const newKeyring = prepared.ok ? prepared.prepared.keyring : null;
        if (head === h.fixture.head) {
          expect(await decryptTree(files, h.fixture.oldKeyring)).toEqual(
            h.before,
          );
          expect(result.ok).toBe(false);
          if (!result.ok) {
            const unsettled =
              "unsettled" in result && result.unsettled === true;
            expect(h.engine.getState().suspended).toBe(unsettled);
            expect(unsettled).toBe(result.failure.kind === "outcomeUnknown");
          }
        } else {
          expect(newKeyring).not.toBeNull();
          expect(h.fixture.adapter.repo.getRef(MAIN_BRANCH)).toBe(head);
          expect(
            await keyStateOf(files, h.fixture.oldKeyring, newKeyring!),
          ).toBe("new");
          expect(await decryptTree(files, newKeyring!)).toEqual(h.before);
          expect(result.ok).toBe(true);
          if (result.ok) expect(result.check).not.toBe("mismatch");
        }
      }
    });
  }
});

const MANY_IMAGES = GITHUB_WRITE_LIMITS.perMinute + 10;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

function manyImageIds(): ImageId[] {
  return Array.from(
    { length: MANY_IMAGES },
    (_, i) => "c".repeat(24) + BASE32[Math.floor(i / 32)] + BASE32[i % 32],
  );
}

async function manyImages(
  keyring: Keyring,
): Promise<Record<string, string | Uint8Array>> {
  const files: Record<string, string | Uint8Array> = {};
  const images = new Map<ImageId, ImageRecord>();
  for (const id of manyImageIds()) {
    const envelope = await encryptImage(keyring, id, IMAGE_PAYLOAD);
    files[imageFilePath(id)] = envelope;
    images.set(id, {
      blobSha: await gitBlobShaOfBytes(envelope),
      owners: [{ state: "active", path: ["Welcome"] }],
    });
  }
  files[IMAGE_INDEX_PATH] = await encryptImageIndex(keyring, {
    writable: true,
    images,
    tombstones: new Map(),
  });
  return files;
}

async function setupPaced(): Promise<
  Harness & { readonly requestTimes: number[] }
> {
  const seeded = await createRekeyFixture({ extraFiles: manyImages });
  let onRequest = () => {};
  const fixture: RekeyFixture = {
    ...seeded,
    adapter: new FakeAdapter({
      repo: seeded.adapter.repo,
      onContentCreatingRequest: () => onRequest(),
    }),
  };
  const h = await setup({ fixture });
  const requestTimes: number[] = [];
  onRequest = () => {
    h.deps.rateBudget.record();
    requestTimes.push(h.clock.now());
  };
  return {
    ...h,
    deps: {
      ...h.deps,
      sleep: async (ms) => h.clock.advance(ms),
    },
    requestTimes,
  };
}

describe("changing the passphrase with more images than the per-minute budget", () => {
  it("paces the image uploads and lands one commit readable with the new key", async () => {
    const h = await setupPaced();
    expect(h.deps.adapter.limits).toEqual(GITHUB_WRITE_LIMITS);

    const result = await changePassphrase(h);
    if (!result.ok) throw new Error(result.failure.kind);

    expect(result.check).toBe("matched");
    const { head, files, images } = await readTree(h.fixture.adapter);
    expect(h.fixture.adapter.repo.getCommit(head)!.parent).toBe(h.fixture.head);
    expect(h.requestTimes.length).toBeGreaterThan(GITHUB_WRITE_LIMITS.perMinute);
    for (const start of h.requestTimes) {
      expect(
        h.requestTimes.filter((t) => t >= start && t < start + 60_000).length,
      ).toBeLessThanOrEqual(GITHUB_WRITE_LIMITS.perMinute);
    }
    expect(images.size).toBe(MANY_IMAGES);
    for (const id of manyImageIds()) {
      expect(
        await decryptImage(result.keyring, id, images.get(imageFilePath(id))!),
      ).toEqual(IMAGE_PAYLOAD);
    }
    const index = await decryptImageIndex(
      result.keyring,
      files.get(IMAGE_INDEX_PATH)!,
    );
    expect(index.images.size).toBe(MANY_IMAGES);
  });

  it("leaves main unchanged and resumes the engine when an image upload fails", async () => {
    const h = await setupPaced();
    const prepared = await preparePassphraseChange(h.deps, INPUT);
    if (!prepared.ok) throw new Error(prepared.failure.kind);
    h.fixture.adapter.failNext("createBlob", new StorageError("Server"));

    const result = await commitPassphraseChange(h.deps, prepared.prepared);

    expect(result).toEqual({
      ok: false,
      failure: { kind: "storage", error: { kind: "server" } },
    });
    await expectUnchanged(h);
  });
});

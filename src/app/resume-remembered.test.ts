import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Keyring } from "../crypto/keyring";
import { StorageError, type StorageErrorKind } from "../forge/errors";
import { delegateAdapter } from "../forge/fake/delegating-adapter";
import { createFakeShareStore } from "../forge/fake/fake-share-store";
import { parseNotesRepoId } from "../forge/native/notes-repo-id";
import { createStorageProviderRegistry } from "../forge/registry";
import type { StorageAdapter } from "../forge/storage-adapter";
import type { Session } from "../session/session";
import { sampleNotesRepoKeyring } from "../testing/sample-notes-repo/sample-notes-repo-keyring";
import { createSampleNotesRepoAdapter } from "../testing/sample-notes-repo/seed-sample-notes-repo";
import {
  createFakeNativeStorage,
  FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
} from "../testing/fake-forge/fake-native-storage";
import { resumeRemembered } from "./resume-remembered";

let keyring: Keyring;

beforeAll(async () => {
  keyring = await sampleNotesRepoKeyring();
});

function rememberedSession(): Session {
  return {
    repoUrl: "https://github.com/alice/notes",
    coordinates: { provider: "github", owner: "alice", repo: "notes" },
    accessToken: "token",
    keyring,
  };
}

function setup(
  session: Session | null,
  adapter: StorageAdapter,
  startFromCache?: (
    session: Session,
    adapter: StorageAdapter,
  ) => Promise<boolean>,
) {
  const clearAfterFailure = vi.fn((_session: Session | null) =>
    Promise.resolve(),
  );
  const onSessionLoaded = vi.fn((_session: Session) => Promise.resolve());
  const run = () =>
    resumeRemembered({
      store: { loadRememberedSession: () => Promise.resolve(session) },
      registry: createStorageProviderRegistry({ storageServiceUrl: null }),
      loginDeps: {
        createAdapter: () => adapter,
        loginMethodOf: () => undefined,
      },
      onSessionLoaded,
      startFromCache,
      clearAfterFailure,
    });
  return { run, clearAfterFailure, onSessionLoaded };
}

async function failingAdapter(kind: StorageErrorKind): Promise<StorageAdapter> {
  return delegateAdapter(await createSampleNotesRepoAdapter(), {
    inspect: () => Promise.reject(new StorageError(kind)),
  });
}

describe("resumeRemembered", () => {
  it("clears leftover data and reports none without a remembered session", async () => {
    const h = setup(null, await createSampleNotesRepoAdapter());

    expect(await h.run()).toEqual({ kind: "none" });
    expect(h.clearAfterFailure).toHaveBeenCalledExactlyOnceWith(null);
    expect(h.onSessionLoaded).not.toHaveBeenCalled();
  });

  it("reports none for a session whose provider this build doesn't offer", async () => {
    const session: Session = {
      repoUrl: null,
      coordinates: {
        provider: "native",
        notesRepoId: parseNotesRepoId("0123456789abcdefghjkmnpqrstv")!,
      },
      accessToken: "token",
      keyring,
    };
    const h = setup(session, await createSampleNotesRepoAdapter());

    expect(await h.run()).toEqual({ kind: "none" });
    expect(h.clearAfterFailure).toHaveBeenCalledExactlyOnceWith(session);
    expect(h.onSessionLoaded).not.toHaveBeenCalled();
  });

  it("logs in with the remembered session and the current head", async () => {
    const session = rememberedSession();
    const adapter = await createSampleNotesRepoAdapter();
    const h = setup(session, adapter);

    const result = await h.run();

    expect(result).toEqual({
      kind: "loggedIn",
      session,
      adapter,
      head: await adapter.getHead(),
    });
    expect(h.onSessionLoaded).toHaveBeenCalledExactlyOnceWith(session);
    expect(h.clearAfterFailure).not.toHaveBeenCalled();
  });

  it("keeps the remembered data after a transient failure", async () => {
    const h = setup(rememberedSession(), await failingAdapter("Network"));

    expect(await h.run()).toEqual({
      kind: "failed",
      error: { kind: "network" },
      transient: true,
    });
    expect(h.clearAfterFailure).not.toHaveBeenCalled();
  });

  it("clears the remembered data after a failure that will not go away", async () => {
    const session = rememberedSession();
    const h = setup(session, await failingAdapter("Unauthorized"));

    expect(await h.run()).toEqual({
      kind: "failed",
      error: { kind: "unauthorized" },
      transient: false,
    });
    expect(h.clearAfterFailure).toHaveBeenCalledExactlyOnceWith(session);
  });

  it("starts from the cache without checking the session with the forge", async () => {
    const session = rememberedSession();
    const inspect = vi.fn(() => Promise.reject(new StorageError("Network")));
    const adapter = delegateAdapter(await createSampleNotesRepoAdapter(), {
      inspect,
    });
    const startFromCache = vi.fn(() => Promise.resolve(true));
    const h = setup(session, adapter, startFromCache);

    expect(await h.run()).toEqual({ kind: "startedFromCache" });
    expect(startFromCache).toHaveBeenCalledExactlyOnceWith(session, adapter);
    expect(inspect).not.toHaveBeenCalled();
    expect(h.clearAfterFailure).not.toHaveBeenCalled();
  });

  it("fails for good, clearing the remembered data, when the notes repo was deleted", async () => {
    const storage = await createFakeNativeStorage({
      shares: { store: createFakeShareStore(), provider: "native" },
      wrap: (_notesRepoId, adapter) => adapter,
    });
    storage.deleteNotesRepo(FAKE_NATIVE_SAMPLE_NOTES_REPO_ID);
    const coordinates = {
      provider: "native",
      notesRepoId: FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
    } as const;
    const session: Session = {
      repoUrl: null,
      coordinates,
      accessToken: "token",
      keyring,
    };
    const clearAfterFailure = vi.fn((_session: Session | null) =>
      Promise.resolve(),
    );

    const result = await resumeRemembered({
      store: { loadRememberedSession: () => Promise.resolve(session) },
      registry: {
        ...createStorageProviderRegistry({ storageServiceUrl: null }),
        native: storage.provider,
      },
      loginDeps: {
        createAdapter: (_coordinates, options) =>
          storage.provider.createAdapter(coordinates, options),
        loginMethodOf: () => undefined,
      },
      clearAfterFailure,
    });

    expect(result).toEqual({
      kind: "failed",
      error: { kind: "notesRepoGone" },
      transient: false,
    });
    expect(clearAfterFailure).toHaveBeenCalledExactlyOnceWith(session);
  });

  it("checks the session with the forge when nothing is cached", async () => {
    const adapter = await createSampleNotesRepoAdapter();
    const h = setup(rememberedSession(), adapter, () => Promise.resolve(false));

    expect(await h.run()).toMatchObject({ kind: "loggedIn", adapter });
  });
});

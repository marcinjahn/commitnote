import { describe, expect, it } from "vitest";
import { NATIVE_CAPABILITIES } from "../../forge/native/native-capabilities";
import { parseNotesRepoId } from "../../forge/native/notes-repo-id";
import { declaredCapabilities } from "../../forge/provider-capabilities";
import { createFakeShareStore } from "../../forge/fake/fake-share-store";
import { REPO_CONFIG_PATH } from "../../format/v1";
import { sampleNotesRepo } from "../sample-notes-repo/seed-sample-notes-repo";
import {
  createFakeNativeStorage,
  FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
} from "./fake-native-storage";

function createStorage() {
  return createFakeNativeStorage({
    shares: { store: createFakeShareStore(), provider: "github" },
    wrap: (_notesRepoId, adapter) => adapter,
  });
}

function notesRepoId(input: string) {
  const id = parseNotesRepoId(input);
  if (id === null) throw new Error(`not a notes repo ID: ${input}`);
  return id;
}

const OPTIONS = { accessToken: "some-access-token" };

const UNKNOWN_ID = notesRepoId("zzzzzzzzzzzzzzzzzzzzzzzzzzzz");

function notesRepoLogin(provider: Awaited<ReturnType<typeof createStorage>>["provider"]) {
  const { loginMethod } = provider;
  if (loginMethod.kind !== "notes-repo-id") {
    throw new Error("expected the notes repo ID login method");
  }
  return loginMethod;
}

describe("createFakeNativeStorage", () => {
  it("declares the real provider's capabilities and login method", async () => {
    const { provider } = await createStorage();

    expect(provider.id).toBe("native");
    expect(provider.name).toBe("Native storage");
    expect(provider.capabilities).toEqual(NATIVE_CAPABILITIES);
    expect(provider.loginMethod.kind).toBe("notes-repo-id");
  });

  it("hands out adapters whose capabilities agree with the declaration", async () => {
    const { provider } = await createStorage();

    for (const id of [FAKE_NATIVE_SAMPLE_NOTES_REPO_ID, UNKNOWN_ID]) {
      const adapter = provider.createAdapter(
        { provider: "native", notesRepoId: id },
        OPTIONS,
      );
      expect(declaredCapabilities(adapter.capabilities)).toEqual(
        provider.capabilities,
      );
    }
  });

  it("seeds the sample notes repo under its notes repo ID", async () => {
    const { provider } = await createStorage();

    expect(parseNotesRepoId(FAKE_NATIVE_SAMPLE_NOTES_REPO_ID)).toBe(
      FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
    );
    expect(
      await notesRepoLogin(provider).readPublicParameters(
        FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
      ),
    ).toBe(sampleNotesRepo.commits[0].files[REPO_CONFIG_PATH]);
    const adapter = provider.createAdapter(
      { provider: "native", notesRepoId: FAKE_NATIVE_SAMPLE_NOTES_REPO_ID },
      OPTIONS,
    );
    expect(await adapter.inspect()).toMatchObject({
      kind: "populated",
      canWrite: true,
    });
  });

  it("has no public parameters for an unknown notes repo", async () => {
    const { provider } = await createStorage();

    expect(await notesRepoLogin(provider).readPublicParameters(UNKNOWN_ID)).toBeNull();
  });

  it("creates an empty notes repo for an unknown ID that initialize fills", async () => {
    const { provider, notesRepos } = await createStorage();
    const login = notesRepoLogin(provider);
    const coordinates = { provider: "native", notesRepoId: UNKNOWN_ID } as const;

    const adapter = provider.createAdapter(coordinates, OPTIONS);
    expect(notesRepos.has(UNKNOWN_ID)).toBe(true);
    expect(await adapter.inspect()).toEqual({ kind: "empty", canWrite: true });
    await expect(adapter.getHead()).rejects.toMatchObject({ kind: "NotFound" });
    expect(await login.readPublicParameters(UNKNOWN_ID)).toBeNull();

    const config = '{"formatVersion":1}';
    expect((await adapter.initialize(config, "init")).kind).toBe("ok");

    expect(await login.readPublicParameters(UNKNOWN_ID)).toBe(config);
    const again = provider.createAdapter(coordinates, OPTIONS);
    expect((await again.inspect()).kind).toBe("populated");
  });

  it("wraps each notes repo's adapter once", async () => {
    const wrapped: string[] = [];
    const { provider } = await createFakeNativeStorage({
      shares: { store: createFakeShareStore(), provider: "github" },
      wrap: (notesRepoId, adapter) => {
        wrapped.push(notesRepoId);
        return adapter;
      },
    });
    const coordinates = { provider: "native", notesRepoId: UNKNOWN_ID } as const;

    const first = provider.createAdapter(coordinates, OPTIONS);

    expect(provider.createAdapter(coordinates, OPTIONS)).toBe(first);
    expect(wrapped).toEqual([UNKNOWN_ID]);
  });

  describe("deleting a notes repo", () => {
    const sampleCoordinates = {
      provider: "native",
      notesRepoId: FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
    } as const;

    function deletion(adapter: ReturnType<typeof createAdapterOf>) {
      const { dataDeletion } = adapter.capabilities;
      if (dataDeletion.by !== "app") throw new Error("expected deletion by the app");
      return dataDeletion;
    }

    function createAdapterOf(
      storage: Awaited<ReturnType<typeof createStorage>>,
      coordinates: { readonly provider: "native"; readonly notesRepoId: typeof UNKNOWN_ID },
    ) {
      return storage.provider.createAdapter(coordinates, OPTIONS);
    }

    it("makes the adapter's own deletion vanish the notes repo", async () => {
      const storage = await createStorage();
      const adapter = createAdapterOf(storage, sampleCoordinates);

      await deletion(adapter).deleteNotesRepo();

      expect(storage.notesRepos.has(FAKE_NATIVE_SAMPLE_NOTES_REPO_ID)).toBe(false);
      expect(
        await notesRepoLogin(storage.provider).readPublicParameters(
          FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
        ),
      ).toBeNull();
      await expect(adapter.getHead()).rejects.toMatchObject({ kind: "NotFound" });
      expect(await deletion(adapter).notesRepoExists()).toBe(false);
    });

    it("makes a session's adapter answer NotFound when deleted by another device", async () => {
      const storage = await createStorage();
      const adapter = createAdapterOf(storage, sampleCoordinates);
      await adapter.getHead();

      storage.deleteNotesRepo(FAKE_NATIVE_SAMPLE_NOTES_REPO_ID);

      await expect(adapter.getHead()).rejects.toMatchObject({ kind: "NotFound" });
      await expect(adapter.inspect()).rejects.toMatchObject({ kind: "NotFound" });
      expect(await deletion(adapter).notesRepoExists()).toBe(false);
    });

    it("lets the ID be created again, empty", async () => {
      const storage = await createStorage();
      const old = createAdapterOf(storage, sampleCoordinates);
      storage.deleteNotesRepo(FAKE_NATIVE_SAMPLE_NOTES_REPO_ID);

      const recreated = createAdapterOf(storage, sampleCoordinates);

      expect(recreated).not.toBe(old);
      expect(await recreated.inspect()).toEqual({ kind: "empty", canWrite: true });
      expect(
        await notesRepoLogin(storage.provider).readPublicParameters(
          FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
        ),
      ).toBeNull();
      await expect(old.getHead()).rejects.toMatchObject({ kind: "NotFound" });

      const config = '{"formatVersion":1}';
      expect((await recreated.initialize(config, "init")).kind).toBe("ok");
      expect(
        await notesRepoLogin(storage.provider).readPublicParameters(
          FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
        ),
      ).toBe(config);
    });

    it("keeps other notes repos and the shares of the deleted one", async () => {
      const shares = { store: createFakeShareStore(), provider: "native" } as const;
      const storage = await createFakeNativeStorage({
        shares,
        wrap: (_notesRepoId, adapter) => adapter,
      });
      const other = createAdapterOf(storage, { provider: "native", notesRepoId: UNKNOWN_ID });
      const adapter = createAdapterOf(storage, sampleCoordinates);
      const locator = await adapter.shareHost.create({ envelope: "envelope", images: [] });

      storage.deleteNotesRepo(FAKE_NATIVE_SAMPLE_NOTES_REPO_ID);

      expect(shares.store.read(locator)).toBeDefined();
      await expect(other.getHead()).rejects.toMatchObject({ kind: "NotFound" });
      expect(storage.notesRepos.has(UNKNOWN_ID)).toBe(true);
    });

    it("rejects deleting a notes repo it does not hold", async () => {
      const storage = await createStorage();

      expect(() => storage.deleteNotesRepo(UNKNOWN_ID)).toThrow();
    });
  });
});

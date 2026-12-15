import {
  FakeForgeAdapter,
  type FakeForgeAdapterShares,
} from "../../forge/fake/fake-forge-adapter";
import type { NotesRepoId } from "../../forge/native/notes-repo-id";
import { NATIVE_CAPABILITIES } from "../../forge/native/native-capabilities";
import { PROVIDER_NAMES } from "../../forge/provider-id";
import type { StorageAdapter } from "../../forge/storage-adapter";
import type { StorageProvider } from "../../forge/storage-provider";
import { MAIN_BRANCH, REPO_CONFIG_PATH } from "../../format/v1";
import { createSampleNotesRepoAdapter } from "../sample-notes-repo/seed-sample-notes-repo";
import { FAKE_NATIVE_SAMPLE_NOTES_REPO_ID } from "./fake-native-sample-id";
import { delay, type ForgeLatency } from "./forge-latency";

export { FAKE_NATIVE_SAMPLE_NOTES_REPO_ID };

export interface FakeNativeStorage {
  readonly provider: StorageProvider<"native">;
  /**
   * Notes repos by notes repo ID, including those the provider created for
   * IDs it had not seen.
   */
  readonly notesRepos: ReadonlyMap<string, FakeForgeAdapter>;
  /**
   * Delete a notes repo as another device would: its adapters answer
   * `NotFound` from then on and the ID can be created again, empty.
   */
  deleteNotesRepo(notesRepoId: string): void;
}

export async function createFakeNativeStorage(options: {
  readonly shares: FakeForgeAdapterShares;
  readonly latency?: ForgeLatency;
  /** Applies latency and holds to an adapter handed out by the provider. */
  readonly wrap: (
    notesRepoId: NotesRepoId,
    adapter: StorageAdapter,
  ) => StorageAdapter;
}): Promise<FakeNativeStorage> {
  const { shares, latency, wrap } = options;
  const notesRepos = new Map<string, FakeForgeAdapter>();
  const wrapped = new Map<string, StorageAdapter>();

  function forget(notesRepoId: string, notesRepo: FakeForgeAdapter): void {
    if (notesRepos.get(notesRepoId) !== notesRepo) return;
    notesRepos.delete(notesRepoId);
    wrapped.delete(notesRepoId);
  }

  const sampleNotesRepo = await createSampleNotesRepoAdapter({
    shares,
    capabilities: NATIVE_CAPABILITIES,
    onNotesRepoDeleted: () =>
      forget(FAKE_NATIVE_SAMPLE_NOTES_REPO_ID, sampleNotesRepo),
  });
  notesRepos.set(FAKE_NATIVE_SAMPLE_NOTES_REPO_ID, sampleNotesRepo);

  const provider: StorageProvider<"native"> = {
    id: "native",
    name: PROVIDER_NAMES.native,
    capabilities: NATIVE_CAPABILITIES,
    loginMethod: {
      kind: "notes-repo-id",
      async readPublicParameters(notesRepoId) {
        if (latency !== undefined) await delay(latency.inspectMs);
        const repo = notesRepos.get(notesRepoId)?.repo;
        const head = repo?.getRef(MAIN_BRANCH);
        if (repo === undefined || head === undefined) return null;
        const configSha = repo.fileAt(head, REPO_CONFIG_PATH);
        return configSha === undefined ? null : (repo.getBlob(configSha) ?? null);
      },
    },
    createAdapter({ notesRepoId }) {
      let adapter = wrapped.get(notesRepoId);
      if (adapter === undefined) {
        let notesRepo = notesRepos.get(notesRepoId);
        if (notesRepo === undefined) {
          const created: FakeForgeAdapter = new FakeForgeAdapter({
            shares,
            capabilities: NATIVE_CAPABILITIES,
            onNotesRepoDeleted: () => forget(notesRepoId, created),
          });
          notesRepo = created;
          notesRepos.set(notesRepoId, notesRepo);
        }
        adapter = wrap(notesRepoId, notesRepo);
        wrapped.set(notesRepoId, adapter);
      }
      return adapter;
    },
  };
  return {
    provider,
    notesRepos,
    deleteNotesRepo(notesRepoId) {
      const notesRepo = notesRepos.get(notesRepoId);
      if (notesRepo === undefined) {
        throw new Error("No such notes repo in the fake Native storage");
      }
      notesRepo.deleteNotesRepoFromAnotherDevice();
    },
  };
}

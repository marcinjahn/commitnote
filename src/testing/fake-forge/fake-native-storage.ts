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
import { delay, type ForgeLatency } from "./forge-latency";

/**
 * Opens with the sample notes repo passphrase. It must not occur in the
 * production bundle, so it is no run of the notes repo ID alphabet.
 */
export const FAKE_NATIVE_SAMPLE_NOTES_REPO_ID =
  "7k3m9q2x5b8d4f6h1j0n3p5r7t9v" as NotesRepoId;

export interface FakeNativeStorage {
  readonly provider: StorageProvider<"native">;
  /**
   * Notes repos by notes repo ID, including those the provider created for
   * IDs it had not seen.
   */
  readonly notesRepos: ReadonlyMap<string, FakeForgeAdapter>;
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
  const notesRepos = new Map<string, FakeForgeAdapter>([
    [
      FAKE_NATIVE_SAMPLE_NOTES_REPO_ID,
      await createSampleNotesRepoAdapter({
        shares,
        capabilities: NATIVE_CAPABILITIES,
      }),
    ],
  ]);
  const wrapped = new Map<string, StorageAdapter>();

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
          notesRepo = new FakeForgeAdapter({
            shares,
            capabilities: NATIVE_CAPABILITIES,
          });
          notesRepos.set(notesRepoId, notesRepo);
        }
        adapter = wrap(notesRepoId, notesRepo);
        wrapped.set(notesRepoId, adapter);
      }
      return adapter;
    },
  };
  return { provider, notesRepos };
}

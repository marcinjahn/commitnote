import { FakeForgeAdapter } from "../../forge/fake/fake-forge-adapter";
import { fakeForgeCapabilities } from "../../forge/fake/fake-forge-capabilities";
import { InMemoryGitRepo } from "../../forge/fake/in-memory-git-repo";
import type { NotesRepoId } from "../../forge/native/notes-repo-id";
import { PROVIDER_NAMES } from "../../forge/provider-id";
import type { StorageProviderRegistry } from "../../forge/registry";

/** Adds a Native storage provider that keeps its notes repos in memory. */
export function withInMemoryNativeStorage(
  base: StorageProviderRegistry,
): StorageProviderRegistry {
  const repos = new Map<
    NotesRepoId,
    { repo: InMemoryGitRepo; adapters: Set<FakeForgeAdapter> }
  >();
  const capabilities = fakeForgeCapabilities(20, { by: "app" });
  return {
    ...base,
    native: {
      id: "native",
      name: PROVIDER_NAMES.native,
      capabilities,
      loginMethod: {
        kind: "notes-repo-id",
        async readPublicParameters(notesRepoId) {
          const repo = repos.get(notesRepoId)?.repo;
          if (repo === undefined) return null;
          const inspection = await new FakeForgeAdapter({ repo }).inspect();
          return inspection.kind === "populated"
            ? (inspection.main?.repoConfigText ?? null)
            : null;
        },
      },
      createAdapter({ notesRepoId }, options) {
        let notesRepo = repos.get(notesRepoId);
        if (notesRepo === undefined) {
          notesRepo = { repo: new InMemoryGitRepo(), adapters: new Set() };
          repos.set(notesRepoId, notesRepo);
        }
        const { repo, adapters } = notesRepo;
        const adapter: FakeForgeAdapter = new FakeForgeAdapter({
          repo,
          capabilities,
          onContentCreatingRequest: options.onContentCreatingRequest,
          onNotesRepoDeleted: () => {
            if (repos.get(notesRepoId)?.repo === repo) repos.delete(notesRepoId);
            for (const other of adapters) {
              other.deleteNotesRepoFromAnotherDevice();
            }
          },
        });
        adapters.add(adapter);
        return adapter;
      },
    },
  };
}

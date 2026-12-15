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
  const repos = new Map<NotesRepoId, InMemoryGitRepo>();
  const capabilities = fakeForgeCapabilities(20);
  return {
    ...base,
    native: {
      id: "native",
      name: PROVIDER_NAMES.native,
      capabilities,
      loginMethod: {
        kind: "notes-repo-id",
        async readPublicParameters(notesRepoId) {
          const repo = repos.get(notesRepoId);
          if (repo === undefined) return null;
          const inspection = await new FakeForgeAdapter({ repo }).inspect();
          return inspection.kind === "populated"
            ? (inspection.main?.repoConfigText ?? null)
            : null;
        },
      },
      createAdapter({ notesRepoId }, options) {
        let repo = repos.get(notesRepoId);
        if (repo === undefined) {
          repo = new InMemoryGitRepo();
          repos.set(notesRepoId, repo);
        }
        return new FakeForgeAdapter({
          repo,
          capabilities,
          onContentCreatingRequest: options.onContentCreatingRequest,
        });
      },
    },
  };
}

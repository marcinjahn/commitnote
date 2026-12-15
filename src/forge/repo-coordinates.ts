import type { NotesRepoId } from "./native/notes-repo-id";
import type { ProviderId } from "./provider-id";

export interface ForgeRepoLocation {
  readonly owner: string;
  readonly repo: string;
}

interface RepoLocationOf {
  readonly github: ForgeRepoLocation;
  readonly gitlab: ForgeRepoLocation;
  readonly native: { readonly notesRepoId: NotesRepoId };
}

export type RepoCoordinatesOf<P extends ProviderId> = P extends ProviderId
  ? { readonly provider: P } & RepoLocationOf[P]
  : never;

export type RepoCoordinates = RepoCoordinatesOf<ProviderId>;

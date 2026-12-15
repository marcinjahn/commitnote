import type {
  StorageAdapter,
  StorageAdapterOptions,
} from "./storage-adapter";
import type { ProviderCapabilities } from "./provider-capabilities";
import type { NotesRepoId } from "./native/notes-repo-id";
import type { ProviderId } from "./provider-id";
import type { RepoCoordinatesOf } from "./repo-coordinates";

export interface RepositorySummary<P extends ProviderId = ProviderId> {
  readonly coordinates: RepoCoordinatesOf<P>;
  readonly url: string;
  readonly private: boolean;
}

export interface AccessTokenAndRepositoryLogin<
  P extends ProviderId = ProviderId,
> {
  readonly kind: "access-token-and-repository";
  /** Short sentence telling the user which token to create. */
  readonly accessTokenHint?: string;
  accessTokenCreationUrl(now: Date): string;
  repositoryCreationUrl(): string;
  /** Throws StorageError. */
  listRepositories(accessToken: string): Promise<RepositorySummary<P>[]>;
}

export interface NotesRepoIdLogin {
  readonly kind: "notes-repo-id";
  /**
   * Reads a notes repo's public parameters without authenticating. Null when
   * the notes repo does not exist. Throws StorageError.
   */
  readPublicParameters(notesRepoId: NotesRepoId): Promise<string | null>;
}

export type LoginMethod<P extends ProviderId = ProviderId> =
  AccessTokenAndRepositoryLogin<P> | NotesRepoIdLogin;

export interface StorageProvider<P extends ProviderId = ProviderId> {
  readonly id: P;
  readonly name: string;
  readonly capabilities: ProviderCapabilities;
  readonly loginMethod: LoginMethod<P>;
  createAdapter(
    coordinates: RepoCoordinatesOf<P>,
    options: StorageAdapterOptions,
  ): StorageAdapter;
}

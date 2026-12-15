import type {
  StorageAdapter,
  StorageAdapterOptions,
} from "./storage-adapter";
import type { ProviderCapabilities } from "./provider-capabilities";
import type { ProviderId, RepoCoordinates } from "./repo-coordinates";

export interface RepositorySummary {
  readonly coordinates: RepoCoordinates;
  readonly url: string;
  readonly private: boolean;
}

export interface StorageProvider {
  readonly id: ProviderId;
  readonly name: string;
  readonly capabilities: ProviderCapabilities;
  /** Short sentence telling the user which token to create. */
  readonly accessTokenHint?: string;
  accessTokenCreationUrl(now: Date): string;
  repositoryCreationUrl(): string;
  /** Throws StorageError. */
  listRepositories(accessToken: string): Promise<RepositorySummary[]>;
  createAdapter(
    coordinates: RepoCoordinates,
    options: StorageAdapterOptions,
  ): StorageAdapter;
}

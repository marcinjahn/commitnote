import { createGitHubProvider } from "./github/github-provider";
import { createGitLabProvider } from "./gitlab/gitlab-provider";
import type { StorageAdapter, StorageAdapterOptions } from "./storage-adapter";
import type { StorageProvider } from "./storage-provider";
import type { ProviderId, RepoCoordinates } from "./repo-coordinates";

export type StorageAdapterFactory = (
  coordinates: RepoCoordinates,
  options: StorageAdapterOptions,
) => StorageAdapter;

export type StorageProviderRegistry = Readonly<Record<ProviderId, StorageProvider>>;

export const storageProviderRegistry: StorageProviderRegistry = {
  github: createGitHubProvider(),
  gitlab: createGitLabProvider(),
};

export function storageProviders(registry: StorageProviderRegistry): StorageProvider[] {
  return Object.values(registry);
}

export function adapterFactoryFor(
  registry: StorageProviderRegistry,
): StorageAdapterFactory {
  return (coordinates, options) =>
    registry[coordinates.provider].createAdapter(coordinates, options);
}

import { createGitHubProvider } from "./github/github-provider";
import { createGitLabProvider } from "./gitlab/gitlab-provider";
import type { StorageAdapter, StorageAdapterOptions } from "./storage-adapter";
import type { StorageProvider } from "./storage-provider";
import type { ProviderId } from "./provider-id";
import type { RepoCoordinates, RepoCoordinatesOf } from "./repo-coordinates";

export type StorageAdapterFactory = (
  coordinates: RepoCoordinates,
  options: StorageAdapterOptions,
) => StorageAdapter;

export type StorageProviderRegistry = {
  readonly [P in ProviderId]: StorageProvider<P>;
};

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
    createAdapterFor(registry, coordinates, options);
}

function createAdapterFor<P extends ProviderId>(
  registry: StorageProviderRegistry,
  coordinates: RepoCoordinatesOf<P>,
  options: StorageAdapterOptions,
): StorageAdapter {
  return registry[coordinates.provider].createAdapter(coordinates, options);
}

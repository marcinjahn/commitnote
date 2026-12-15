import { createGitHubProvider } from "./github/github-provider";
import { createGitLabProvider } from "./gitlab/gitlab-provider";
import { StorageError } from "./errors";
import { createNativeProvider } from "./native/native-provider";
import type { StorageAdapter, StorageAdapterOptions } from "./storage-adapter";
import type { StorageProvider } from "./storage-provider";
import {
  PROVIDER_NAMES,
  type BuildConfiguredProviderId,
  type ProviderId,
} from "./provider-id";
import type { RepoCoordinates, RepoCoordinatesOf } from "./repo-coordinates";

export type StorageAdapterFactory = (
  coordinates: RepoCoordinates,
  options: StorageAdapterOptions,
) => StorageAdapter;

export type StorageProviderRegistry = {
  readonly [P in Exclude<ProviderId, BuildConfiguredProviderId>]: StorageProvider<P>;
} & {
  readonly [P in BuildConfiguredProviderId]?: StorageProvider<P>;
};

export interface StorageProviderRegistryOptions {
  /** The storage service's origin; null in builds without Native storage. */
  readonly storageServiceUrl: string | null;
  readonly fetch?: typeof fetch;
}

export function createStorageProviderRegistry(
  options: StorageProviderRegistryOptions,
): StorageProviderRegistry {
  const { storageServiceUrl, fetch } = options;
  return {
    github: createGitHubProvider({ fetch }),
    gitlab: createGitLabProvider({ fetch }),
    ...(storageServiceUrl
      ? { native: createNativeProvider({ serviceUrl: storageServiceUrl, fetch }) }
      : {}),
  };
}

export function providerFor<P extends ProviderId>(
  registry: StorageProviderRegistry,
  id: P,
): StorageProvider<P> | undefined {
  return (registry as { readonly [Q in P]?: StorageProvider<Q> })[id];
}

export function nameOfProvider(
  registry: StorageProviderRegistry,
  id: ProviderId,
): string {
  return providerFor(registry, id)?.name ?? PROVIDER_NAMES[id];
}

/** The order providers are offered in, with Native storage first. */
export const PROVIDER_LIST_ORDER: readonly ProviderId[] = [
  "native",
  "github",
  "gitlab",
];

export function storageProviders(registry: StorageProviderRegistry): StorageProvider[] {
  return PROVIDER_LIST_ORDER.flatMap((id) => providerFor(registry, id) ?? []);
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
  const provider = providerFor(registry, coordinates.provider);
  if (provider === undefined) {
    throw new StorageError("NotFound", {
      message: `No storage provider for ${coordinates.provider}`,
    });
  }
  return provider.createAdapter(coordinates, options);
}

import { nameOfProvider, providerFor } from "../forge/registry";
import type { StorageProviderRegistry } from "../forge/registry";
import type { ProviderId } from "../forge/provider-id";
import type { LoginMethod, StorageProvider } from "../forge/storage-provider";

/** What message text may depend on about the provider it talks about. */
export interface ProviderWording {
  readonly name: string;
  readonly loginMethod: LoginMethod["kind"];
  readonly repositoryLink: boolean;
}

export function providerWording(
  provider: Pick<StorageProvider, "name" | "loginMethod" | "capabilities">,
): ProviderWording {
  return {
    name: provider.name,
    loginMethod: provider.loginMethod.kind,
    repositoryLink: provider.capabilities.repositoryLink,
  };
}

/** For when no provider is known yet; reads as a forge with no name. */
export const UNKNOWN_PROVIDER_WORDING: ProviderWording = {
  name: "",
  loginMethod: "access-token-and-repository",
  repositoryLink: true,
};

/** Wording for a provider the registry may not hold, such as one a build does not configure. */
export function providerWordingFor(
  registry: StorageProviderRegistry,
  id: ProviderId,
): ProviderWording {
  const provider = providerFor(registry, id);
  return provider === undefined
    ? { ...UNKNOWN_PROVIDER_WORDING, name: nameOfProvider(registry, id) }
    : providerWording(provider);
}

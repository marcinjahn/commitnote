import type { ProviderCapabilities } from "../provider-capabilities";

/** What `FakeForgeAdapter` really does; only the sharing limit differs per slot. */
export function fakeForgeCapabilities(
  maxSharedImages: number,
): ProviderCapabilities {
  return {
    atomicCommits: "native",
    historyRemoval: true,
    blobPreUpload: true,
    observedRateLimit: true,
    sharing: {
      maxImages: maxSharedImages,
      needsExtraTokenPermissions: true,
    },
    repositoryLink: true,
  };
}

import type {
  DataDeletionCapability,
  ProviderCapabilities,
} from "../provider-capabilities";

/** What `FakeForgeAdapter` really does; only the sharing limit and data deletion differ per slot. */
export function fakeForgeCapabilities(
  maxSharedImages: number,
  dataDeletion: DataDeletionCapability,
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
    dataDeletion,
  };
}

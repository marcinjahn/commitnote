import type { ProviderCapabilities } from "../provider-capabilities";

export const GITHUB_CAPABILITIES: ProviderCapabilities = {
  atomicCommits: "native",
  historyRemoval: true,
  blobPreUpload: true,
  observedRateLimit: true,
  sharing: { maxImages: 20, needsExtraTokenPermissions: true },
  repositoryLink: true,
};

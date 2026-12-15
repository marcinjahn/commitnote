import type { ProviderCapabilities } from "../provider-capabilities";

export const GITLAB_CAPABILITIES: ProviderCapabilities = {
  atomicCommits: "afterSetup",
  historyRemoval: false,
  blobPreUpload: false,
  observedRateLimit: true,
  sharing: { maxImages: 9, needsExtraTokenPermissions: true },
  repositoryLink: true,
};

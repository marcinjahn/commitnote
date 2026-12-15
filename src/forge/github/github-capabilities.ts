import type {
  DataDeletionCapability,
  ProviderCapabilities,
} from "../provider-capabilities";

export const GITHUB_DATA_DELETION = {
  by: "user",
  shareNoun: "secret gists",
  repositoryDeleteHint: "open its Settings and choose Delete this repository",
} as const satisfies DataDeletionCapability;

export const GITHUB_CAPABILITIES: ProviderCapabilities = {
  atomicCommits: "native",
  historyRemoval: true,
  blobPreUpload: true,
  observedRateLimit: true,
  sharing: { maxImages: 20, needsExtraTokenPermissions: true },
  repositoryLink: true,
  dataDeletion: GITHUB_DATA_DELETION,
};

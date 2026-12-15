import type {
  DataDeletionCapability,
  ProviderCapabilities,
} from "../provider-capabilities";

export const GITLAB_DATA_DELETION = {
  by: "user",
  shareNoun: "snippets",
  repositoryDeleteHint: "open the project's Actions menu and choose Delete",
} as const satisfies DataDeletionCapability;

export const GITLAB_CAPABILITIES: ProviderCapabilities = {
  atomicCommits: "afterSetup",
  historyRemoval: false,
  blobPreUpload: false,
  observedRateLimit: true,
  sharing: { maxImages: 9, needsExtraTokenPermissions: true },
  repositoryLink: true,
  dataDeletion: GITLAB_DATA_DELETION,
};

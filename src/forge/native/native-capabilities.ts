import type { ProviderCapabilities } from "../provider-capabilities";
import type { StorageWriteLimits } from "../storage-adapter";

export const NATIVE_CAPABILITIES: ProviderCapabilities = {
  atomicCommits: "native",
  historyRemoval: true,
  blobPreUpload: true,
  observedRateLimit: false,
  sharing: { maxImages: 20, needsExtraTokenPermissions: false },
  repositoryLink: false,
  dataDeletion: { by: "app" },
};

// The storage service has no per-minute limits; it reports its daily
// allowances with 503, so this budget only has to never delay a save.
export const NATIVE_WRITE_LIMITS: StorageWriteLimits = {
  perMinute: 600,
  perHour: 20_000,
};

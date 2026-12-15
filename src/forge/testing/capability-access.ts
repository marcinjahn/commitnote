import type { AdapterCapabilityOf } from "../provider-capabilities";
import type { StorageAdapter } from "../storage-adapter";

type OptionalOperationKey =
  | "historyRemoval"
  | "blobPreUpload"
  | "observedRateLimit";

/** The adapter's operations for `key`, failing the test when it does not support them. */
export function supportedCapability<K extends OptionalOperationKey>(
  adapter: StorageAdapter,
  key: K,
): Extract<AdapterCapabilityOf[K], { readonly supported: true }> {
  const capability = adapter.capabilities[key];
  if (!capability.supported) {
    throw new Error(`expected the adapter to support ${key}`);
  }
  return capability as Extract<
    AdapterCapabilityOf[K],
    { readonly supported: true }
  >;
}

/** The adapter's atomic commit operations, failing the test when its commits are native. */
export function afterSetupAtomicCommits(
  adapter: StorageAdapter,
): Extract<
  AdapterCapabilityOf["atomicCommits"],
  { readonly kind: "afterSetup" }
> {
  const { atomicCommits } = adapter.capabilities;
  if (atomicCommits.kind !== "afterSetup") {
    throw new Error("expected atomic commits that need setup");
  }
  return atomicCommits;
}

/** The adapter's data deletion operations, failing the test when the user deletes the data. */
export function appDataDeletion(
  adapter: StorageAdapter,
): Extract<AdapterCapabilityOf["dataDeletion"], { readonly by: "app" }> {
  const { dataDeletion } = adapter.capabilities;
  if (dataDeletion.by !== "app") {
    throw new Error("expected data deletion by the app");
  }
  return dataDeletion;
}

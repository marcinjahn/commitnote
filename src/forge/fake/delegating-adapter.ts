import type { AdapterCapabilities } from "../provider-capabilities";
import type { StorageAdapter } from "../storage-adapter";

type DelegateOverrides = Omit<Partial<StorageAdapter>, "capabilities"> & {
  readonly capabilities?: Partial<AdapterCapabilities>;
};

/**
 * Forwards every member to `inner` and applies `overrides`. Capability
 * overrides replace single entries of `inner.capabilities`.
 */
export function delegateAdapter(
  inner: StorageAdapter,
  overrides: DelegateOverrides = {},
): StorageAdapter {
  return {
    limits: inner.limits,
    shareHost: inner.shareHost,
    commitCost: (changes, options) => inner.commitCost(changes, options),
    inspect: () => inner.inspect(),
    initialize: (configText, message) => inner.initialize(configText, message),
    getHead: () => inner.getHead(),
    listTree: (commitSha) => inner.listTree(commitSha),
    readBlob: (sha) => inner.readBlob(sha),
    readBlobBytes: (sha) => inner.readBlobBytes(sha),
    commit: (request) => inner.commit(request),
    listCommits: (request) => inner.listCommits(request),
    findOldestCommit: (request) => inner.findOldestCommit(request),
    readFileAt: (commitSha, path) => inner.readFileAt(commitSha, path),
    ...overrides,
    capabilities: { ...inner.capabilities, ...overrides.capabilities },
  };
}

import type { StorageAdapter } from "../storage-adapter";

/**
 * Forwards the required members to `inner` and applies `overrides`. Optional
 * members stay absent unless an override provides them, except
 * `observedRateLimit`, which is forwarded when `inner` has it.
 */
export function delegateAdapter(
  inner: StorageAdapter,
  overrides: Partial<StorageAdapter> = {},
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
    ...(inner.observedRateLimit
      ? { observedRateLimit: () => inner.observedRateLimit!() }
      : {}),
    ...overrides,
  };
}

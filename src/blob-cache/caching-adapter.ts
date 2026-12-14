import type { StorageAdapter } from "../forge/storage-adapter";
import type { BlobCache } from "./blob-cache";

export function withBlobCache(
  inner: StorageAdapter,
  cache: BlobCache,
): StorageAdapter {
  const createBlob = inner.createBlob?.bind(inner);
  return {
    limits: inner.limits,
    shareHost: inner.shareHost,
    commitCost: inner.commitCost.bind(inner),
    inspect: inner.inspect.bind(inner),
    initialize: inner.initialize.bind(inner),
    getHead: inner.getHead.bind(inner),
    listTree: inner.listTree.bind(inner),
    async readBlob(sha) {
      const hit = await cache.read(sha);
      if (hit !== null) return hit;
      const text = await inner.readBlob(sha);
      cache.fill(sha, text);
      return text;
    },
    async readBlobBytes(sha) {
      const hit = await cache.readBytes(sha);
      if (hit !== null) return hit;
      const bytes = await inner.readBlobBytes(sha);
      cache.fillBytes(sha, bytes);
      return bytes;
    },
    async commit(request) {
      const result = await inner.commit(request);
      if (result.kind === "ok") cache.fillCommit(request.changes);
      return result;
    },
    listCommits: inner.listCommits.bind(inner),
    findOldestCommit: inner.findOldestCommit.bind(inner),
    readFileAt: inner.readFileAt.bind(inner),
    ...(inner.atomicCommitSupport
      ? { atomicCommitSupport: inner.atomicCommitSupport.bind(inner) }
      : {}),
    ...(inner.enableAtomicCommits
      ? { enableAtomicCommits: inner.enableAtomicCommits.bind(inner) }
      : {}),
    ...(inner.replaceHistory
      ? { replaceHistory: inner.replaceHistory.bind(inner) }
      : {}),
    ...(createBlob
      ? {
          async createBlob(bytes: Uint8Array) {
            const sha = await createBlob(bytes);
            cache.fillBytes(sha, bytes);
            return sha;
          },
        }
      : {}),
    ...(inner.sweepAbandoned
      ? { sweepAbandoned: inner.sweepAbandoned.bind(inner) }
      : {}),
    ...(inner.observedRateLimit
      ? { observedRateLimit: inner.observedRateLimit.bind(inner) }
      : {}),
  };
}

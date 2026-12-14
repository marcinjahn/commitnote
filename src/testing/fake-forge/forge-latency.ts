import type { StorageAdapter } from "../../forge/storage-adapter";

export interface ForgeLatency {
  readonly listRepositoriesMs: number;
  readonly inspectMs: number;
  readonly initializeMs: number;
  readonly getHeadMs: number;
  readonly listTreeMs: number;
  readonly readBlobMs: number;
  readonly commitMs: number;
  readonly listCommitsMs: number;
  readonly readFileAtMs: number;
}

// A GitHub commit through the Git Data API is several sequential requests
// (blobs, tree, commit, ref update), so it is far slower than a single read.
export const GITHUB_LIKE_LATENCY: ForgeLatency = {
  listRepositoriesMs: 350,
  inspectMs: 400,
  initializeMs: 900,
  getHeadMs: 150,
  listTreeMs: 250,
  readBlobMs: 150,
  commitMs: 1200,
  listCommitsMs: 300,
  readFileAtMs: 200,
};

export const NO_LATENCY: ForgeLatency = {
  listRepositoriesMs: 0,
  inspectMs: 0,
  initializeMs: 0,
  getHeadMs: 0,
  listTreeMs: 0,
  readBlobMs: 0,
  commitMs: 0,
  listCommitsMs: 0,
  readFileAtMs: 0,
};

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function delayed<T>(ms: number, run: () => Promise<T>): Promise<T> {
  return delay(ms).then(run);
}

export function withLatency(
  adapter: StorageAdapter,
  latency: ForgeLatency,
): StorageAdapter {
  const replaceHistory = adapter.replaceHistory?.bind(adapter);
  const createBlob = adapter.createBlob?.bind(adapter);
  const shareHost = adapter.shareHost;
  const observedRateLimit = adapter.observedRateLimit?.bind(adapter);
  return {
    limits: adapter.limits,
    commitCost: (...args) => adapter.commitCost(...args),
    inspect: () => delayed(latency.inspectMs, () => adapter.inspect()),
    initialize: (...args) =>
      delayed(latency.initializeMs, () => adapter.initialize(...args)),
    getHead: () => delayed(latency.getHeadMs, () => adapter.getHead()),
    listTree: (...args) =>
      delayed(latency.listTreeMs, () => adapter.listTree(...args)),
    readBlob: (...args) =>
      delayed(latency.readBlobMs, () => adapter.readBlob(...args)),
    readBlobBytes: (...args) =>
      delayed(latency.readBlobMs, () => adapter.readBlobBytes(...args)),
    commit: (...args) =>
      delayed(latency.commitMs, () => adapter.commit(...args)),
    listCommits: (...args) =>
      delayed(latency.listCommitsMs, () => adapter.listCommits(...args)),
    findOldestCommit: (...args) =>
      delayed(latency.listCommitsMs, () => adapter.findOldestCommit(...args)),
    readFileAt: (...args) =>
      delayed(latency.readFileAtMs, () => adapter.readFileAt(...args)),
    shareHost: {
      maxImages: shareHost.maxImages,
      create: (...args) =>
        delayed(latency.commitMs, () => shareHost.create(...args)),
      update: (...args) =>
        delayed(latency.commitMs, () => shareHost.update(...args)),
      delete: (...args) =>
        delayed(latency.commitMs, () => shareHost.delete(...args)),
    },
    ...(replaceHistory === undefined
      ? {}
      : {
          replaceHistory: (...args) =>
            delayed(latency.commitMs, () => replaceHistory(...args)),
        }),
    ...(createBlob === undefined
      ? {}
      : {
          createBlob: (...args) =>
            delayed(latency.commitMs, () => createBlob(...args)),
        }),
    ...(observedRateLimit === undefined ? {} : { observedRateLimit }),
  };
}

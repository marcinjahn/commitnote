import type { StorageAdapter } from "../../forge/storage-adapter";
import {
  GITHUB_WRITE_LIMITS,
  gitHubCommitCost,
} from "../../forge/github/github-adapter";

export function createLazyForgeAdapter(
  create: () => Promise<StorageAdapter>,
): StorageAdapter {
  let adapter: Promise<StorageAdapter> | undefined;
  const resolved = (): Promise<StorageAdapter> => (adapter ??= create());

  return {
    limits: GITHUB_WRITE_LIMITS,
    commitCost: gitHubCommitCost,
    inspect: () => resolved().then((a) => a.inspect()),
    initialize: (...args) => resolved().then((a) => a.initialize(...args)),
    getHead: () => resolved().then((a) => a.getHead()),
    listTree: (...args) => resolved().then((a) => a.listTree(...args)),
    listCommits: (...args) => resolved().then((a) => a.listCommits(...args)),
    findOldestCommit: (...args) =>
      resolved().then((a) => a.findOldestCommit(...args)),
    readFileAt: (...args) => resolved().then((a) => a.readFileAt(...args)),
    readBlob: (...args) => resolved().then((a) => a.readBlob(...args)),
    readBlobBytes: (...args) =>
      resolved().then((a) => a.readBlobBytes(...args)),
    commit: (...args) => resolved().then((a) => a.commit(...args)),
    shareHost: {
      maxImages: 20,
      create: (...args) => resolved().then((a) => a.shareHost.create(...args)),
      update: (...args) => resolved().then((a) => a.shareHost.update(...args)),
      delete: (...args) => resolved().then((a) => a.shareHost.delete(...args)),
    },
    replaceHistory: (...args) =>
      resolved().then((a) => {
        if (a.replaceHistory === undefined) {
          throw new Error("replaceHistory is not supported");
        }
        return a.replaceHistory(...args);
      }),
    createBlob: (...args) =>
      resolved().then((a) => {
        if (a.createBlob === undefined) {
          throw new Error("createBlob is not supported");
        }
        return a.createBlob(...args);
      }),
  };
}

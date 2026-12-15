import type { FailableOperation } from "../../forge/fake/fake-forge-adapter";
import type { StorageAdapter } from "../../forge/storage-adapter";
import { gateCapabilities } from "./gate-capabilities";

export type HoldableOperation = Exclude<
  FailableOperation,
  "initialize" | "findOldestCommit"
>;

export interface ForgeHolds {
  hold(repoKey: string, operation: HoldableOperation): void;
  release(repoKey: string, operation: HoldableOperation): void;
  wrap(repoKey: string, adapter: StorageAdapter): StorageAdapter;
}

export function createForgeHolds(): ForgeHolds {
  const held = new Map<string, Array<() => void>>();
  const holdKey = (repoKey: string, operation: HoldableOperation) =>
    `${repoKey.toLowerCase()}\n${operation}`;

  function gated<T>(
    repoKey: string,
    operation: HoldableOperation,
    run: () => Promise<T>,
  ): Promise<T> {
    const waiting = held.get(holdKey(repoKey, operation));
    if (waiting === undefined) return run();
    return new Promise<void>((resolve) => waiting.push(resolve)).then(run);
  }

  return {
    hold(repoKey, operation) {
      const key = holdKey(repoKey, operation);
      if (!held.has(key)) held.set(key, []);
    },
    release(repoKey, operation) {
      const key = holdKey(repoKey, operation);
      const waiting = held.get(key);
      if (waiting === undefined) return;
      held.delete(key);
      for (const resume of waiting) resume();
    },
    wrap(repoKey, adapter) {
      const shareHost = adapter.shareHost;
      return {
        limits: adapter.limits,
        commitCost: (...args) => adapter.commitCost(...args),
        inspect: () => gated(repoKey, "inspect", () => adapter.inspect()),
        initialize: (...args) => adapter.initialize(...args),
        getHead: () => gated(repoKey, "getHead", () => adapter.getHead()),
        listTree: (...args) =>
          gated(repoKey, "listTree", () => adapter.listTree(...args)),
        readBlob: (...args) =>
          gated(repoKey, "readBlob", () => adapter.readBlob(...args)),
        readBlobBytes: (...args) =>
          gated(repoKey, "readBlob", () => adapter.readBlobBytes(...args)),
        commit: (...args) =>
          gated(repoKey, "commit", () => adapter.commit(...args)),
        listCommits: (...args) =>
          gated(repoKey, "listCommits", () => adapter.listCommits(...args)),
        findOldestCommit: (...args) => adapter.findOldestCommit(...args),
        readFileAt: (...args) =>
          gated(repoKey, "readFileAt", () => adapter.readFileAt(...args)),
        shareHost: {
          create: (...args) =>
            gated(repoKey, "createShare", () => shareHost.create(...args)),
          update: (...args) =>
            gated(repoKey, "updateShare", () => shareHost.update(...args)),
          delete: (...args) =>
            gated(repoKey, "deleteShare", () => shareHost.delete(...args)),
        },
        capabilities: gateCapabilities(adapter.capabilities, (operation, run) => {
          switch (operation) {
            case "replaceHistory":
              return gated(repoKey, "replaceHistory", run);
            case "createBlob":
              return gated(repoKey, "commit", run);
            default:
              return run();
          }
        }),
      };
    },
  };
}

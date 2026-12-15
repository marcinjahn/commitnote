import type {
  AdapterCapabilities,
  ProviderCapabilities,
} from "../../forge/provider-capabilities";
import type { StorageAdapter } from "../../forge/storage-adapter";
import {
  GITHUB_WRITE_LIMITS,
  gitHubCommitCost,
} from "../../forge/github/github-adapter";

/**
 * Stands in for an adapter that is created on first use. `declared` are the
 * capabilities of the provider it stands in for; each operation delegates to
 * the same capability of the created adapter.
 */
export function createLazyForgeAdapter(
  declared: ProviderCapabilities,
  create: () => Promise<StorageAdapter>,
): StorageAdapter {
  let adapter: Promise<StorageAdapter> | undefined;
  let created: StorageAdapter | undefined;
  const resolved = (): Promise<StorageAdapter> =>
    (adapter ??= create().then((a) => (created = a)));

  const unsupported = (operation: string) =>
    new Error(`${operation} is not supported`);

  const appDataDeletion = (a: StorageAdapter) => {
    const { dataDeletion } = a.capabilities;
    if (dataDeletion.by !== "app") throw unsupported("deleteNotesRepo");
    return dataDeletion;
  };

  const capabilities: AdapterCapabilities = {
    atomicCommits:
      declared.atomicCommits === "native"
        ? { kind: "native" }
        : {
            kind: "afterSetup",
            support: () =>
              resolved().then((a) => {
                const { atomicCommits } = a.capabilities;
                if (atomicCommits.kind !== "afterSetup") {
                  throw unsupported("atomicCommitSupport");
                }
                return atomicCommits.support();
              }),
            enable: () =>
              resolved().then((a) => {
                const { atomicCommits } = a.capabilities;
                if (atomicCommits.kind !== "afterSetup") {
                  throw unsupported("enableAtomicCommits");
                }
                return atomicCommits.enable();
              }),
            sweepAbandoned: () =>
              resolved().then((a) => {
                const { atomicCommits } = a.capabilities;
                if (atomicCommits.kind !== "afterSetup") {
                  throw unsupported("sweepAbandoned");
                }
                return atomicCommits.sweepAbandoned();
              }),
          },
    historyRemoval: declared.historyRemoval
      ? {
          supported: true,
          replaceHistory: (request) =>
            resolved().then((a) => {
              const { historyRemoval } = a.capabilities;
              if (!historyRemoval.supported) {
                throw unsupported("replaceHistory");
              }
              return historyRemoval.replaceHistory(request);
            }),
        }
      : { supported: false },
    blobPreUpload: declared.blobPreUpload
      ? {
          supported: true,
          createBlob: (bytes) =>
            resolved().then((a) => {
              const { blobPreUpload } = a.capabilities;
              if (!blobPreUpload.supported) throw unsupported("createBlob");
              return blobPreUpload.createBlob(bytes);
            }),
        }
      : { supported: false },
    observedRateLimit: declared.observedRateLimit
      ? {
          supported: true,
          current: () => {
            const observed = created?.capabilities.observedRateLimit;
            return observed?.supported ? observed.current() : null;
          },
        }
      : { supported: false },
    sharing: declared.sharing,
    repositoryLink: declared.repositoryLink,
    dataDeletion:
      declared.dataDeletion.by === "app"
        ? {
            by: "app",
            deleteNotesRepo: () =>
              resolved().then((a) => appDataDeletion(a).deleteNotesRepo()),
            notesRepoExists: () =>
              resolved().then((a) => appDataDeletion(a).notesRepoExists()),
          }
        : declared.dataDeletion,
  };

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
      create: (...args) => resolved().then((a) => a.shareHost.create(...args)),
      update: (...args) => resolved().then((a) => a.shareHost.update(...args)),
      delete: (...args) => resolved().then((a) => a.shareHost.delete(...args)),
    },
    capabilities,
  };
}

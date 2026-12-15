import type { AdapterCapabilities } from "../../forge/provider-capabilities";

export type CapabilityOperation =
  | "atomicCommitSupport"
  | "enableAtomicCommits"
  | "sweepAbandoned"
  | "replaceHistory"
  | "createBlob"
  | "deleteNotesRepo"
  | "notesRepoExists";

export type CapabilityGate = <T>(
  operation: CapabilityOperation,
  run: () => Promise<T>,
) => Promise<T>;

/** Routes every asynchronous operation inside `capabilities` through `gate`. */
export function gateCapabilities(
  capabilities: AdapterCapabilities,
  gate: CapabilityGate,
): AdapterCapabilities {
  const { atomicCommits, historyRemoval, blobPreUpload, dataDeletion } =
    capabilities;
  return {
    ...capabilities,
    atomicCommits:
      atomicCommits.kind === "native"
        ? atomicCommits
        : {
            kind: "afterSetup",
            support: () =>
              gate("atomicCommitSupport", () => atomicCommits.support()),
            enable: () =>
              gate("enableAtomicCommits", () => atomicCommits.enable()),
            sweepAbandoned: () =>
              gate("sweepAbandoned", () => atomicCommits.sweepAbandoned()),
          },
    historyRemoval: historyRemoval.supported
      ? {
          supported: true,
          replaceHistory: (request) =>
            gate("replaceHistory", () => historyRemoval.replaceHistory(request)),
        }
      : historyRemoval,
    blobPreUpload: blobPreUpload.supported
      ? {
          supported: true,
          createBlob: (bytes) =>
            gate("createBlob", () => blobPreUpload.createBlob(bytes)),
        }
      : blobPreUpload,
    dataDeletion:
      dataDeletion.by === "app"
        ? {
            by: "app",
            deleteNotesRepo: () =>
              gate("deleteNotesRepo", () => dataDeletion.deleteNotesRepo()),
            notesRepoExists: () =>
              gate("notesRepoExists", () => dataDeletion.notesRepoExists()),
          }
        : dataDeletion,
  };
}

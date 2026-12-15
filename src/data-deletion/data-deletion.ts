import type { Argon2idFunction } from "../crypto/argon2";
import { deriveKeyring, verifyKeyCheck } from "../crypto/keyring";
import { isStorageError } from "../forge/errors";
import type { AdapterCapabilityOf } from "../forge/provider-capabilities";
import type { StorageAdapter } from "../forge/storage-adapter";
import type { ShareIndex } from "../share/share-index";
import type { SyncEngine } from "../sync/sync-engine";
import type { ProviderWording } from "../ui/provider-wording";

export type DataDeletionDescription =
  | { readonly kind: "byApp"; readonly provider: ProviderWording }
  | {
      readonly kind: "byUser";
      readonly provider: ProviderWording;
      readonly repository: string;
      readonly shareNoun: string;
      readonly repositoryDeleteHint: string;
    };

export type DataDeletionStep =
  /**
   * Every known share and the notes repo are gone; the engine stays
   * suspended. `sharesLeft` is null when the share index could not be read.
   */
  | { readonly kind: "deleted"; readonly sharesLeft: number | null }
  | { readonly kind: "wrongPassphrase" }
  | { readonly kind: "refreshFailed" }
  | { readonly kind: "stillSaving" }
  /** `continue()` retries. */
  | {
      readonly kind: "sharesUnreachable";
      readonly deleted: number;
      readonly total: number;
    }
  /** `continue()` deletes the notes repo anyway, leaving these shares. */
  | { readonly kind: "sharesUndeletable"; readonly count: number | null }
  /** `continue()` retries. */
  | { readonly kind: "notesRepoNotDeleted"; readonly sharesDeleted: number }
  | { readonly kind: "unsupported"; readonly sharesDeleted: number }
  /** The engine stopped for good (passphrase changed or notes repo gone). */
  | { readonly kind: "stopped" };

export interface DataDeletionDeps {
  readonly engine: Pick<
    SyncEngine,
    "getState" | "refresh" | "flush" | "suspend" | "resume"
  >;
  readonly adapter: Pick<StorageAdapter, "capabilities" | "shareHost">;
  readonly provider: ProviderWording;
  /** The notes repository as the user knows it, for the user-deletion message. */
  readonly repository: string;
  readonly argon2id: Argon2idFunction;
}

export interface DataDeletion {
  describe(): DataDeletionDescription;
  /** Only for data deletion by the app. */
  start(passphrase: string): Promise<DataDeletionStep>;
  /** Only right after a step that offers to continue. */
  continue(): Promise<DataDeletionStep>;
  /** Resumes the engine if this deletion suspended it. */
  cancel(): void;
}

type Offer = "retry" | "anyway" | null;

type AppDataDeletion = Extract<
  AdapterCapabilityOf["dataDeletion"],
  { readonly by: "app" }
>;

type Suspension =
  | { readonly ok: true; readonly shares: ShareIndex }
  | { readonly ok: false; readonly step: DataDeletionStep };

type ShareFailure = "passing" | "permanent";

function shareFailureOf(error: unknown): ShareFailure | null {
  if (isStorageError(error, "NotFound")) return null;
  return isStorageError(error, "Unauthorized") ? "permanent" : "passing";
}

/**
 * Deletes every share and then the notes repo, stopping before the notes repo
 * whenever a share could not be deleted, unless the user chose to leave the
 * ones that never can be. The caller removes the local data afterwards.
 */
export function createDataDeletion(deps: DataDeletionDeps): DataDeletion {
  const { engine, adapter } = deps;
  const capability = adapter.capabilities.dataDeletion;

  let running = false;
  let finished = false;
  let suspendedHere = false;
  let offer: Offer = null;
  let anyway = false;
  let undeletable = new Set<string>();
  let sharesDeleted = new Set<string>();

  function describe(): DataDeletionDescription {
    if (capability.by === "app") {
      return { kind: "byApp", provider: deps.provider };
    }
    return {
      kind: "byUser",
      provider: deps.provider,
      repository: deps.repository,
      shareNoun: capability.shareNoun,
      repositoryDeleteHint: capability.repositoryDeleteHint,
    };
  }

  function appDeletionOnly(): AppDataDeletion {
    if (capability.by !== "app") throw new Error("The user deletes this data");
    return capability;
  }

  function resumeEngine(): void {
    if (!suspendedHere) return;
    suspendedHere = false;
    engine.resume();
  }

  function stoppedForGood(): boolean {
    return engine.getState().stopped !== null;
  }

  async function exclusively(
    work: () => Promise<DataDeletionStep>,
  ): Promise<DataDeletionStep> {
    if (running) throw new Error("A data deletion step is already running");
    if (finished) throw new Error("The data is already deleted");
    running = true;
    offer = null;
    try {
      return await work();
    } finally {
      running = false;
    }
  }

  async function passphraseMatches(
    passphrase: string,
  ): Promise<boolean | null> {
    const config = engine.getState().synced?.config;
    if (config === undefined) return null;
    const keyring = await deriveKeyring(passphrase, config.kdf, deps.argon2id);
    return verifyKeyCheck(keyring, config);
  }

  async function refreshAndSuspend(): Promise<Suspension> {
    let refreshed = true;
    try {
      await engine.refresh();
    } catch {
      refreshed = false;
    }
    if (stoppedForGood()) return { ok: false, step: { kind: "stopped" } };
    const { synced, refresh } = engine.getState();
    if (!refreshed || refresh.lastError !== null || synced === null) {
      return { ok: false, step: { kind: "refreshFailed" } };
    }
    await engine.flush();
    if (stoppedForGood()) return { ok: false, step: { kind: "stopped" } };
    if (!engine.suspend()) return { ok: false, step: { kind: "stillSaving" } };
    suspendedHere = true;
    // Suspending keeps the synced state that was just refreshed.
    return { ok: true, shares: synced.shares };
  }

  /** Null when every share that may be deleted is gone. */
  async function deleteShares(
    shares: ShareIndex,
  ): Promise<DataDeletionStep | null> {
    const permanent = new Set<string>();
    let deletedThisPass = 0;
    for (const entry of shares.entries.values()) {
      if (undeletable.has(entry.id)) continue;
      try {
        await adapter.shareHost.delete(entry.locator);
      } catch (error) {
        const failure = shareFailureOf(error);
        if (failure === "permanent") {
          permanent.add(entry.id);
          continue;
        }
        if (failure === "passing") {
          resumeEngine();
          offer = "retry";
          return {
            kind: "sharesUnreachable",
            deleted: deletedThisPass,
            total: shares.entries.size,
          };
        }
      }
      deletedThisPass += 1;
      sharesDeleted.add(entry.id);
    }

    if (anyway) {
      for (const id of permanent) undeletable.add(id);
      return null;
    }
    if (permanent.size > 0 || !shares.writable) {
      undeletable = permanent;
      resumeEngine();
      offer = "anyway";
      return {
        kind: "sharesUndeletable",
        count: shares.writable ? permanent.size : null,
      };
    }
    return null;
  }

  async function deleteNotesRepo(
    appDeletion: AppDataDeletion,
    shares: ShareIndex,
  ): Promise<DataDeletionStep> {
    const notDeleted = (): DataDeletionStep => {
      resumeEngine();
      offer = "retry";
      return { kind: "notesRepoNotDeleted", sharesDeleted: sharesDeleted.size };
    };

    try {
      await appDeletion.deleteNotesRepo();
    } catch (error) {
      if (isStorageError(error, "Unauthorized")) {
        resumeEngine();
        // A refresh runs the engine's check for a passphrase changed elsewhere.
        await engine.refresh().catch(() => undefined);
        if (stoppedForGood()) return { kind: "stopped" };
        return notDeleted();
      }
      if (!isStorageError(error, "NotFound")) return notDeleted();
      let exists: boolean;
      try {
        exists = await appDeletion.notesRepoExists();
      } catch {
        return notDeleted();
      }
      if (exists) {
        resumeEngine();
        return { kind: "unsupported", sharesDeleted: sharesDeleted.size };
      }
    }

    finished = true;
    return {
      kind: "deleted",
      sharesLeft: !anyway ? 0 : shares.writable ? undeletable.size : null,
    };
  }

  async function run(appDeletion: AppDataDeletion): Promise<DataDeletionStep> {
    const suspension = await refreshAndSuspend();
    if (!suspension.ok) return suspension.step;
    const sharesStep = await deleteShares(suspension.shares);
    if (sharesStep !== null) return sharesStep;
    return deleteNotesRepo(appDeletion, suspension.shares);
  }

  return {
    describe,

    start(passphrase) {
      return exclusively(async () => {
        const appDeletion = appDeletionOnly();
        anyway = false;
        undeletable = new Set();
        sharesDeleted = new Set();
        if (stoppedForGood()) return { kind: "stopped" };
        const matches = await passphraseMatches(passphrase);
        if (matches === null) return { kind: "refreshFailed" };
        if (!matches) return { kind: "wrongPassphrase" };
        return run(appDeletion);
      });
    },

    continue() {
      const offered = offer;
      if (offered === null) {
        return Promise.reject(new Error("Nothing to continue"));
      }
      return exclusively(() => {
        if (offered === "anyway") anyway = true;
        return run(appDeletionOnly());
      });
    },

    cancel() {
      if (running) throw new Error("A data deletion step is running");
      offer = null;
      if (!finished) resumeEngine();
    },
  };
}

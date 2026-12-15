import type { SyncEngineState, SyncError } from "../../sync/sync-engine";
import type { SyncState } from "../../sync/sync-state";
import { describeMinutes } from "../plural";
import type { ProviderWording } from "../provider-wording";

export const KEY_CHANGED_MESSAGE =
  "The passphrase was changed on another device. Log in again.";
export const NOTES_REPO_GONE_MESSAGE = "This notes repo no longer exists.";
export const STORAGE_FULL_MESSAGE =
  "Your notes repo is full. Your edits are kept on this device. Deleting the old history when you change your passphrase, or removing images, frees space.";
export const TOO_LARGE_MESSAGE =
  "This change is too large to save. Your edits are kept on this device. Remove a large image or make the change in smaller steps.";
export const SERVICE_LIMIT_REACHED_MESSAGE =
  "The storage service has reached its daily limit. Your edits are kept on this device and will sync later.";

export function describeKeyChangedUnsaved(unsavedCount: number): string {
  return unsavedCount === 0
    ? "All your changes were saved before this happened."
    : `${unsavedCount} ${unsavedCount === 1 ? "note or folder was" : "notes or folders were"} not saved and are lost when you log in again. Export your notes first to keep them.`;
}

export function describeSyncState(state: SyncState): string {
  switch (state.kind) {
    case "synced":
      return "Synced";
    case "syncing":
      return "Saving";
    case "out-of-sync":
      switch (state.reason) {
        case "pending":
          return "Out of sync: waiting to save";
        case "failed":
          return "Out of sync: saving failed, will retry";
        case "conflict":
          return "Out of sync: conflict, needs your decision";
      }
  }
}

export function describeOffline(
  hasUnsaved: boolean,
  standalone: boolean,
): string {
  if (!hasUnsaved) return "Offline";
  return standalone
    ? "Offline. Changes will save when you're back online. Keep the app open."
    : "Offline. Changes will save when you're back online. Keep this tab open.";
}

export function describeSaveShortcutResult(input: {
  stopped: boolean;
  suspended: boolean;
  unsavedCount: number;
  settingsPending: boolean;
  offline: boolean;
  waitingForRateBudget: boolean;
  standalone: boolean;
}): string | null {
  if (input.stopped || input.suspended) return null;
  if (input.unsavedCount === 0 && !input.settingsPending) return "All saved";
  if (input.offline) return describeOffline(true, input.standalone);
  if (input.waitingForRateBudget) return "Saving soon (commit limit reached)";
  return null;
}

export function describeSyncStatus(input: {
  state: SyncState;
  offline: boolean;
  hasUnsaved: boolean;
  standalone: boolean;
}): string {
  return input.offline
    ? describeOffline(input.hasUnsaved, input.standalone)
    : describeSyncState(input.state);
}

export function describeSyncError(
  error: SyncError,
  provider: ProviderWording,
): string {
  const { name } = provider;
  const usesNotesRepoId = provider.loginMethod === "notes-repo-id";
  switch (error.kind) {
    case "unauthorized":
      return usesNotesRepoId
        ? `${name} no longer accepts the saved login for this notes repo. Log out and log in again.`
        : "Your access token is no longer valid. Log out and log in again.";
    case "forbidden":
    case "notFound":
      return usesNotesRepoId
        ? `This notes repo can no longer be found on ${name}.`
        : "The notes repo is no longer accessible with this access token.";
    case "rateLimited": {
      return `${name}'s rate limit was reached. Refresh again in ${describeMinutes(error.retryAfterMs)}.`;
    }
    case "serviceLimitReached":
      return SERVICE_LIMIT_REACHED_MESSAGE;
    case "storageFull":
      return STORAGE_FULL_MESSAGE;
    case "tooLarge":
      return TOO_LARGE_MESSAGE;
    case "network":
      return `Could not reach ${name}. Showing the last loaded notes.`;
    case "server":
      return `${name} returned an error. Try Refresh again later.`;
    case "treeTruncated":
      return "This notes repo is too large to load.";
    case "undecryptable":
      return "This note could not be decrypted.";
    case "keyChanged":
      return KEY_CHANGED_MESSAGE;
    case "notesRepoGone":
      return NOTES_REPO_GONE_MESSAGE;
  }
}

export function blockedSaveMessage(
  save: SyncEngineState["save"],
  provider: ProviderWording,
): { readonly tone: "warning" | "error"; readonly text: string } | null {
  if (save.kind !== "waiting" || save.reason !== "failed") return null;
  const { error } = save;
  switch (error?.kind) {
    case "storageFull":
    case "tooLarge":
      return { tone: "error", text: describeSyncError(error, provider) };
    case "serviceLimitReached":
      return { tone: "warning", text: describeSyncError(error, provider) };
    default:
      return null;
  }
}

export function describeUndecryptableFiles(count: number): string {
  return count === 1
    ? "1 file can't be decrypted with this passphrase and is not shown."
    : `${count} files can't be decrypted with this passphrase and are not shown.`;
}

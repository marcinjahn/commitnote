import { EXPORT_NOTES_LABEL } from "../settings/settings-messages";
import { TRY_AGAIN_LABEL } from "../share/share-messages";
import { LOG_OUT_LABEL } from "../passphrase/passphrase-messages";
import { NOTES_REPO_GONE_MESSAGE } from "../browse/sync-messages";
import type { ProviderWording } from "../provider-wording";

/** How many shared links cannot be deleted; `null` when the share index cannot be read, so it is unknown. */
export type UndeletableShares = number | null;

export const DATA_DELETION_TITLE = "Delete all data";
export const DATA_DELETION_CANCEL_LABEL = "Cancel";
export const DATA_DELETION_CLOSE_LABEL = "Close";
export const DATA_DELETION_LOG_OUT_LABEL = LOG_OUT_LABEL;
export const DATA_DELETION_EXPORT_LABEL = EXPORT_NOTES_LABEL;
export const DATA_DELETION_RETRY_LABEL = TRY_AGAIN_LABEL;

export function dataDeletionBody(provider: ProviderWording): readonly string[] {
  return [
    `This deletes your notes repo from ${provider.name}: every note, image and earlier version, and every shared link you created. Shared links stop working for everyone who has them.`,
  ];
}

export const DATA_DELETION_WARNING =
  "Deletion is immediate. It cannot be undone and there is no backup. Notes you have not exported are lost.";
export const DATA_DELETION_PASSPHRASE_PROMPT = "Enter your passphrase to confirm";
export const DATA_DELETION_PASSPHRASE_LABEL = "Passphrase";
export const DATA_DELETION_CONFIRM_LABEL = "Delete everything";
export const DATA_DELETION_WORKING_LABEL = "Deleting…";

export const DATA_DELETION_WRONG_PASSPHRASE_MESSAGE =
  "Wrong passphrase. Nothing was deleted.";
export const DATA_DELETION_STILL_SAVING_MESSAGE =
  "Your latest changes are still being saved. Try again in a moment. Nothing was deleted.";
export const DATA_DELETION_ANYWAY_LABEL = "Delete notes repo anyway";

export function dataDeletionRefreshFailedMessage(
  provider: ProviderWording,
): string {
  return `Could not reach ${provider.name}. Nothing was deleted.`;
}

export function dataDeletionSharesUnreachableMessage(
  deleted: number,
  total: number,
): string {
  return total === 1
    ? "The shared link could not be reached, so your notes repo was not deleted."
    : `${deleted} of ${total} shared links were deleted. The others could not be reached, so your notes repo was not deleted.`;
}

export function dataDeletionUndeletableSharesMessage(
  count: UndeletableShares,
): string {
  if (count === null) {
    return "The list of your shared links cannot be read on this device, so they cannot be deleted from it. If you continue, your notes repo is deleted and those links stay readable by anyone who has them. They cannot be deleted later.";
  }
  return count === 1
    ? "1 shared link cannot be deleted from this device. If you continue, your notes repo is deleted and that link stays readable by anyone who has it. It cannot be deleted later."
    : `${count} shared links cannot be deleted from this device. If you continue, your notes repo is deleted and those links stay readable by anyone who has them. They cannot be deleted later.`;
}

export function dataDeletionNotesRepoNotDeletedMessage(
  sharesDeleted: boolean,
): string {
  return sharesDeleted
    ? "Your shared links were deleted, but your notes repo could not be deleted. Nothing else changed."
    : "Your notes repo could not be deleted. Nothing was deleted.";
}

export function dataDeletionUnsupportedMessage(sharesDeleted: boolean): string {
  return sharesDeleted
    ? "This storage service cannot delete notes repos, so your notes repo was not deleted. Your shared links were deleted."
    : "This storage service cannot delete notes repos. Nothing was deleted.";
}

export const DATA_DELETED_NOTICE =
  "Your notes repo and its shared links were deleted, and removed from this device.";

export function dataDeletedWithLinksLeftNotice(
  count: UndeletableShares,
): string {
  const deleted = "Your notes repo was deleted and removed from this device.";
  if (count === null) {
    return `${deleted} Its shared links could not be deleted and stay readable by anyone who has them.`;
  }
  return count === 1
    ? `${deleted} 1 shared link could not be deleted and stays readable by anyone who has it.`
    : `${deleted} ${count} shared links could not be deleted and stay readable by anyone who has them.`;
}

export const NOTES_REPO_GONE_TITLE = "This notes repo no longer exists";
export const NOTES_REPO_GONE_REMOVE_LABEL = "Remove from this device";
export const NOTES_REPO_GONE_EXPORT_LABEL = EXPORT_NOTES_LABEL;
export const NOTES_REPO_GONE_STATUS = NOTES_REPO_GONE_MESSAGE;

export function notesRepoGoneBody(provider: ProviderWording): string {
  return `It was deleted from ${provider.name}, on this device or another one, and cannot be restored. This device still has the notes it had loaded. You can export them before removing them.`;
}

export function notesRepoGoneLeftOutNotesMessage(count: number): string {
  return count === 1
    ? "1 note could not be included because this device does not have it. This export is not complete."
    : `${count} notes could not be included because this device does not have them. This export is not complete.`;
}

export function notesRepoGoneLoginMessage(provider: ProviderWording): string {
  return `This notes repo no longer exists. It was deleted from ${provider.name}.`;
}

/** What the user-deletion message names about its provider; both come from the `dataDeletion` capability. */
export interface UserDeletionTexts {
  readonly shareNoun: string;
  readonly repositoryDeleteHint: string;
}

export function dataDeletionByUserBody(
  provider: ProviderWording,
  repository: string,
  texts: UserDeletionTexts,
): readonly string[] {
  const { name } = provider;
  return [
    `Your notes live in your own ${name} repository, ${repository}. commitnote keeps no copy of them and stores nothing about you on its side, so there is nothing for us to delete.`,
    `To delete your notes, delete the repository on ${name}: ${texts.repositoryDeleteHint}.`,
    `Shared links are ${texts.shareNoun} in your ${name} account. Revoke them under Shared links first, or delete them on ${name}.`,
    "This device keeps an encrypted copy of your notes and, while you stay logged in, your access token and keys. Logging out removes them.",
  ];
}

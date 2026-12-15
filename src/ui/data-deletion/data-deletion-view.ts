import type {
  DataDeletionDescription,
  DataDeletionStep,
} from "../../data-deletion/data-deletion";
import type { ProviderWording } from "../provider-wording";
import {
  DATA_DELETED_NOTICE,
  DATA_DELETION_ANYWAY_LABEL,
  DATA_DELETION_CANCEL_LABEL,
  DATA_DELETION_CLOSE_LABEL,
  DATA_DELETION_CONFIRM_LABEL,
  DATA_DELETION_EXPORT_LABEL,
  DATA_DELETION_LOG_OUT_LABEL,
  DATA_DELETION_PASSPHRASE_LABEL,
  DATA_DELETION_PASSPHRASE_PROMPT,
  DATA_DELETION_RETRY_LABEL,
  DATA_DELETION_STILL_SAVING_MESSAGE,
  DATA_DELETION_TITLE,
  DATA_DELETION_WARNING,
  DATA_DELETION_WORKING_LABEL,
  DATA_DELETION_WRONG_PASSPHRASE_MESSAGE,
  NOTES_REPO_GONE_EXPORT_LABEL,
  NOTES_REPO_GONE_REMOVE_LABEL,
  NOTES_REPO_GONE_TITLE,
  dataDeletedWithLinksLeftNotice,
  dataDeletionBody,
  dataDeletionByUserBody,
  dataDeletionNotesRepoNotDeletedMessage,
  dataDeletionRefreshFailedMessage,
  dataDeletionSharesUnreachableMessage,
  dataDeletionUndeletableSharesMessage,
  dataDeletionUnsupportedMessage,
  notesRepoGoneBody,
} from "./data-deletion-messages";

export type DataDeletionConfirmationCopy = {
  title: string;
  body: string[];
  warning: string;
  exportLabel: string;
  passphrasePrompt: string;
  passphraseLabel: string;
  cancelLabel: string;
  confirmLabel: string;
  workingLabel: string;
};

export type DataDeletionMessageCopy = {
  title: string;
  body: string[];
  closeLabel: string;
  logOutLabel: string;
};

export type DataDeletionForm =
  | { kind: "byApp"; copy: DataDeletionConfirmationCopy }
  | { kind: "byUser"; copy: DataDeletionMessageCopy };

export type DataDeletionOutcome =
  /** The data is deleted; the session ends next. */
  | { kind: "deleted" }
  /** Nothing was deleted; the form stays. */
  | { kind: "failed"; message: string; clearPassphrase: boolean }
  | { kind: "retry"; message: string; retryLabel: string; cancelLabel: string }
  | {
      kind: "confirmAnyway";
      message: string;
      confirmLabel: string;
      cancelLabel: string;
    }
  /** The session stopped for good; its own screen follows. */
  | { kind: "stopped" };

export type NotesRepoGoneView = {
  title: string;
  message: string;
  exportLabel: string;
  removeLabel: string;
};

export function dataDeletionForm(
  description: DataDeletionDescription,
): DataDeletionForm {
  if (description.kind === "byUser") {
    return {
      kind: "byUser",
      copy: {
        title: DATA_DELETION_TITLE,
        body: [
          ...dataDeletionByUserBody(
            description.provider,
            description.repository,
            description,
          ),
        ],
        closeLabel: DATA_DELETION_CLOSE_LABEL,
        logOutLabel: DATA_DELETION_LOG_OUT_LABEL,
      },
    };
  }
  return {
    kind: "byApp",
    copy: {
      title: DATA_DELETION_TITLE,
      body: [...dataDeletionBody(description.provider)],
      warning: DATA_DELETION_WARNING,
      exportLabel: DATA_DELETION_EXPORT_LABEL,
      passphrasePrompt: DATA_DELETION_PASSPHRASE_PROMPT,
      passphraseLabel: DATA_DELETION_PASSPHRASE_LABEL,
      cancelLabel: DATA_DELETION_CANCEL_LABEL,
      confirmLabel: DATA_DELETION_CONFIRM_LABEL,
      workingLabel: DATA_DELETION_WORKING_LABEL,
    },
  };
}

function failed(message: string, clearPassphrase = false): DataDeletionOutcome {
  return { kind: "failed", message, clearPassphrase };
}

function retry(message: string): DataDeletionOutcome {
  return {
    kind: "retry",
    message,
    retryLabel: DATA_DELETION_RETRY_LABEL,
    cancelLabel: DATA_DELETION_CANCEL_LABEL,
  };
}

export function dataDeletionOutcome(
  step: DataDeletionStep,
  provider: ProviderWording,
): DataDeletionOutcome {
  switch (step.kind) {
    case "deleted":
      return { kind: "deleted" };
    case "stopped":
      return { kind: "stopped" };
    case "wrongPassphrase":
      return failed(DATA_DELETION_WRONG_PASSPHRASE_MESSAGE, true);
    case "refreshFailed":
      return failed(dataDeletionRefreshFailedMessage(provider));
    case "stillSaving":
      return failed(DATA_DELETION_STILL_SAVING_MESSAGE);
    case "unsupported":
      return failed(dataDeletionUnsupportedMessage(step.sharesDeleted > 0));
    case "sharesUnreachable":
      return retry(
        dataDeletionSharesUnreachableMessage(step.deleted, step.total),
      );
    case "notesRepoNotDeleted":
      return retry(
        dataDeletionNotesRepoNotDeletedMessage(step.sharesDeleted > 0),
      );
    case "sharesUndeletable":
      return {
        kind: "confirmAnyway",
        message: dataDeletionUndeletableSharesMessage(step.count),
        confirmLabel: DATA_DELETION_ANYWAY_LABEL,
        cancelLabel: DATA_DELETION_CANCEL_LABEL,
      };
  }
}

/** What the login screen says once the data is deleted. */
export function dataDeletedNotice(sharesLeft: number | null): string {
  return sharesLeft === 0
    ? DATA_DELETED_NOTICE
    : dataDeletedWithLinksLeftNotice(sharesLeft);
}

export function notesRepoGoneView(
  provider: ProviderWording,
): NotesRepoGoneView {
  return {
    title: NOTES_REPO_GONE_TITLE,
    message: notesRepoGoneBody(provider),
    exportLabel: NOTES_REPO_GONE_EXPORT_LABEL,
    removeLabel: NOTES_REPO_GONE_REMOVE_LABEL,
  };
}

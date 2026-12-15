import { describe, expect, it } from "vitest";
import type { DataDeletionStep } from "../../data-deletion/data-deletion";
import type { ProviderWording } from "../provider-wording";
import {
  DATA_DELETED_NOTICE,
  DATA_DELETION_ANYWAY_LABEL,
  DATA_DELETION_CANCEL_LABEL,
  DATA_DELETION_RETRY_LABEL,
  DATA_DELETION_WRONG_PASSPHRASE_MESSAGE,
  dataDeletedWithLinksLeftNotice,
  dataDeletionBody,
  dataDeletionByUserBody,
  dataDeletionNotesRepoNotDeletedMessage,
  dataDeletionRefreshFailedMessage,
  dataDeletionSharesUnreachableMessage,
  dataDeletionUndeletableSharesMessage,
  dataDeletionUnsupportedMessage,
} from "./data-deletion-messages";
import {
  dataDeletedNotice,
  dataDeletionForm,
  dataDeletionOutcome,
  type DataDeletionOutcome,
} from "./data-deletion-view";

const provider: ProviderWording = {
  name: "Sample storage",
  loginMethod: "notes-repo-id",
  repositoryLink: false,
};

describe("dataDeletionForm", () => {
  it("asks for the passphrase for data deletion by the app", () => {
    const form = dataDeletionForm({ kind: "byApp", provider });

    expect(form.kind).toBe("byApp");
    expect(form.copy.body).toEqual(dataDeletionBody(provider));
  });

  it("tells the user where to delete for data deletion by the user", () => {
    const texts = {
      shareNoun: "snippets",
      repositoryDeleteHint: "open Settings",
    };

    const form = dataDeletionForm({
      kind: "byUser",
      provider,
      repository: "me/notes",
      ...texts,
    });

    expect(form.kind).toBe("byUser");
    expect(form.copy.body).toEqual(
      dataDeletionByUserBody(provider, "me/notes", texts),
    );
  });
});

describe("dataDeletionOutcome", () => {
  const retry = (message: string): DataDeletionOutcome => ({
    kind: "retry",
    message,
    retryLabel: DATA_DELETION_RETRY_LABEL,
    cancelLabel: DATA_DELETION_CANCEL_LABEL,
  });
  const failed = (
    message: string,
    clearPassphrase = false,
  ): DataDeletionOutcome => ({
    kind: "failed",
    message,
    clearPassphrase,
  });

  it.each<[DataDeletionStep, DataDeletionOutcome]>([
    [{ kind: "deleted", sharesLeft: 2 }, { kind: "deleted" }],
    [{ kind: "stopped" }, { kind: "stopped" }],
    [
      { kind: "wrongPassphrase" },
      failed(DATA_DELETION_WRONG_PASSPHRASE_MESSAGE, true),
    ],
    [
      { kind: "refreshFailed" },
      failed(dataDeletionRefreshFailedMessage(provider)),
    ],
    [
      { kind: "unsupported", sharesDeleted: 2 },
      failed(dataDeletionUnsupportedMessage(true)),
    ],
    [
      { kind: "sharesUnreachable", deleted: 1, total: 3 },
      retry(dataDeletionSharesUnreachableMessage(1, 3)),
    ],
    [
      { kind: "notesRepoNotDeleted", sharesDeleted: 0 },
      retry(dataDeletionNotesRepoNotDeletedMessage(false)),
    ],
    [
      { kind: "sharesUndeletable", count: null },
      {
        kind: "confirmAnyway",
        message: dataDeletionUndeletableSharesMessage(null),
        confirmLabel: DATA_DELETION_ANYWAY_LABEL,
        cancelLabel: DATA_DELETION_CANCEL_LABEL,
      },
    ],
  ])("maps %o", (step, outcome) => {
    expect(dataDeletionOutcome(step, provider)).toEqual(outcome);
  });

  it("keeps the passphrase while the latest changes are saved", () => {
    expect(
      dataDeletionOutcome({ kind: "stillSaving" }, provider),
    ).toMatchObject({
      kind: "failed",
      clearPassphrase: false,
    });
  });
});

describe("dataDeletedNotice", () => {
  it.each([
    [0, DATA_DELETED_NOTICE],
    [2, dataDeletedWithLinksLeftNotice(2)],
    [null, dataDeletedWithLinksLeftNotice(null)],
  ])("words %s shared links left", (sharesLeft, notice) => {
    expect(dataDeletedNotice(sharesLeft)).toBe(notice);
  });
});

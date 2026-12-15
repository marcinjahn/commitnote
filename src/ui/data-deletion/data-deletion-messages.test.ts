import { describe, expect, it } from "vitest";
import type { ProviderWording } from "../provider-wording";
import {
  DATA_DELETION_WARNING,
  dataDeletedWithLinksLeftNotice,
  dataDeletionBody,
  dataDeletionByUserBody,
  dataDeletionNotesRepoNotDeletedMessage,
  dataDeletionRefreshFailedMessage,
  dataDeletionSharesUnreachableMessage,
  dataDeletionUndeletableSharesMessage,
  dataDeletionUnsupportedMessage,
  notesRepoGoneBody,
  notesRepoGoneLeftOutNotesMessage,
  notesRepoGoneLoginMessage,
} from "./data-deletion-messages";

const provider: ProviderWording = {
  name: "Sample storage",
  loginMethod: "notes-repo-id",
  repositoryLink: false,
};

describe("delete-all-data warning", () => {
  it("says that deletion is immediate", () => {
    expect(DATA_DELETION_WARNING).toBe(
      "Deletion is immediate. It cannot be undone and there is no backup. Notes you have not exported are lost.",
    );
  });
});

describe("shares that cannot be deleted", () => {
  it.each([
    [1, "1 shared link cannot be deleted", "that link stays readable"],
    [3, "3 shared links cannot be deleted", "those links stay readable"],
    [null, "The list of your shared links cannot be read", "those links stay readable"],
  ])("words %s", (count, start, readable) => {
    const message = dataDeletionUndeletableSharesMessage(count);
    expect(message.startsWith(start)).toBe(true);
    expect(message).toContain(readable);
  });
});

describe("shared links that could not be reached", () => {
  it.each([
    [0, 1, "The shared link could not be reached, so your notes repo was not deleted."],
    [
      2,
      5,
      "2 of 5 shared links were deleted. The others could not be reached, so your notes repo was not deleted.",
    ],
  ])("words %s of %s", (deleted, total, expected) => {
    expect(dataDeletionSharesUnreachableMessage(deleted, total)).toBe(expected);
  });
});

describe("login notice after deletion", () => {
  it.each([
    [1, "1 shared link could not be deleted and stays readable by anyone who has it."],
    [4, "4 shared links could not be deleted and stay readable by anyone who has them."],
    [null, "Its shared links could not be deleted and stay readable by anyone who has them."],
  ])("words %s links left", (count, tail) => {
    expect(dataDeletedWithLinksLeftNotice(count)).toBe(
      `Your notes repo was deleted and removed from this device. ${tail}`,
    );
  });
});

describe("notes left out of the notes repo gone export", () => {
  it.each([
    [
      1,
      "1 note could not be included because this device does not have it. This export is not complete.",
    ],
    [
      3,
      "3 notes could not be included because this device does not have them. This export is not complete.",
    ],
  ])("words %s left out", (count, expected) => {
    expect(notesRepoGoneLeftOutNotesMessage(count)).toBe(expected);
  });
});

describe("outcomes that depend on whether shares were deleted", () => {
  it("words a failed notes repo delete", () => {
    expect(dataDeletionNotesRepoNotDeletedMessage(false)).toBe(
      "Your notes repo could not be deleted. Nothing was deleted.",
    );
    expect(dataDeletionNotesRepoNotDeletedMessage(true)).toContain(
      "Your shared links were deleted",
    );
  });

  it("words a service without the operation", () => {
    expect(dataDeletionUnsupportedMessage(false)).toBe(
      "This storage service cannot delete notes repos. Nothing was deleted.",
    );
    expect(dataDeletionUnsupportedMessage(true)).toMatch(
      /Your shared links were deleted\.$/,
    );
  });
});

describe("provider name", () => {
  it("is substituted into every text that names it", () => {
    expect(dataDeletionBody(provider)[0]).toContain(
      "deletes your notes repo from Sample storage:",
    );
    expect(dataDeletionRefreshFailedMessage(provider)).toBe(
      "Could not reach Sample storage. Nothing was deleted.",
    );
    expect(notesRepoGoneBody(provider)).toContain("deleted from Sample storage,");
    expect(notesRepoGoneLoginMessage(provider)).toBe(
      "This notes repo no longer exists. It was deleted from Sample storage.",
    );
  });
});

describe("deletion by the user", () => {
  it("fills the provider, repository and capability texts into the paragraphs", () => {
    const paragraphs = dataDeletionByUserBody(
      { name: "GitHub", loginMethod: "access-token-and-repository", repositoryLink: true },
      "owner/notes",
      {
        shareNoun: "secret gists",
        repositoryDeleteHint: "open its Settings and choose Delete this repository",
      },
    );
    expect(paragraphs).toHaveLength(4);
    expect(paragraphs[0]).toContain("your own GitHub repository, owner/notes.");
    expect(paragraphs[1]).toBe(
      "To delete your notes, delete the repository on GitHub: open its Settings and choose Delete this repository.",
    );
    expect(paragraphs[2]).toBe(
      "Shared links are secret gists in your GitHub account. Revoke them under Shared links first, or delete them on GitHub.",
    );
  });
});

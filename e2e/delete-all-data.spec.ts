import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { test, expect } from "./fixtures";
import {
  SAMPLE,
  blobCacheEntryCount,
  expectLoginAlert,
  expectTree,
  fakeForge,
  indexedDbEntryCount,
  openNotes,
} from "./helpers";
import { openNativeNotesRepo } from "./helpers/native-storage";
import { openDataSecurityAction } from "./helpers/settings";
import { shareNote } from "./helpers/sharing";
import { FAKE_NATIVE_SAMPLE_NOTES_REPO_ID } from "../src/testing/fake-forge/fake-native-sample-id";
import {
  DATA_DELETED_NOTICE,
  DATA_DELETION_WRONG_PASSPHRASE_MESSAGE,
  NOTES_REPO_GONE_TITLE,
  dataDeletionSharesUnreachableMessage,
  notesRepoGoneLeftOutNotesMessage,
} from "../src/ui/data-deletion/data-deletion-messages";
import { EXPORT_FAILED_MESSAGE } from "../src/ui/session/session-messages";

const SAMPLE_ID_DISPLAY = "7k3m-9q2x-5b8d-4f6h-1j0n-3p5r-7t9v";
const NO_NOTES_REPO_WITH_ID =
  "No notes repo has this ID. Check the ID and try again.";

function deleteDialog(page: Page) {
  return page.getByRole("dialog", { name: "Delete all data" });
}

async function sessionRecordCount(page: Page): Promise<number> {
  return indexedDbEntryCount(page, "commitnote", "session");
}

test("a GitHub session gets a message only, with Close and Log out", { tag: "@mobile" }, async ({
  page,
}) => {
  await openNotes(page);
  await openDataSecurityAction(page, "Delete all data");

  const dialog = deleteDialog(page);
  await expect(dialog).toContainText("secret gists");
  await expect(dialog).toContainText("Delete this repository");
  await expect(dialog.getByLabel("Passphrase")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await expect(dialog).toHaveCount(0);

  await openDataSecurityAction(page, "Delete all data");
  await deleteDialog(page).getByRole("button", { name: "Log out" }).click();
  await expect(page.getByLabel("Access token")).toBeVisible();
});

test.describe("Native storage", () => {
  test.use({ nativeStorage: true });

  async function openSampleNotes(page: Page): Promise<void> {
    await page.goto("./");
    await openNativeNotesRepo(page, SAMPLE_ID_DISPLAY, SAMPLE.passphrase, {
      rememberMe: true,
    });
    await expectTree(page);
  }

  test("a wrong passphrase deletes nothing and clears the field; export is offered", async ({
    page,
  }) => {
    await openSampleNotes(page);
    await openDataSecurityAction(page, "Delete all data");

    const dialog = deleteDialog(page);
    const passphrase = dialog.getByLabel("Passphrase");
    await passphrase.fill("not the passphrase");
    await dialog.getByRole("button", { name: "Delete everything" }).click();

    await expect(
      dialog.getByRole("alert").getByText(DATA_DELETION_WRONG_PASSPHRASE_MESSAGE),
    ).toBeVisible({ timeout: 30_000 });
    await expect(passphrase).toHaveValue("");
    await expect(
      dialog.getByRole("button", { name: "Delete everything" }),
    ).toBeDisabled();

    const downloadPromise = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "Export notes" }).click();
    const files = unzipSync(await readFile(await (await downloadPromise).path()));
    expect(strFromU8(files["Welcome.md"])).toContain("Notes stay private");
  });

  test("deleting everything ends on the login screen with local data gone", { tag: "@mobile" }, async ({
    page,
  }) => {
    await openSampleNotes(page);
    await expect.poll(() => sessionRecordCount(page)).toBe(1);
    await expect.poll(() => blobCacheEntryCount(page)).toBeGreaterThan(0);
    await openDataSecurityAction(page, "Delete all data");

    const dialog = deleteDialog(page);
    await dialog.getByLabel("Passphrase").fill(SAMPLE.passphrase);
    await dialog.getByRole("button", { name: "Delete everything" }).click();

    const notice = page.getByRole("status").filter({ hasText: DATA_DELETED_NOTICE });
    await expect(notice).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("radio", { name: "Open a notes repo" })).toBeVisible();
    expect(await sessionRecordCount(page)).toBe(0);
    expect(await blobCacheEntryCount(page)).toBe(0);

    await openNativeNotesRepo(page, SAMPLE_ID_DISPLAY, SAMPLE.passphrase);
    await expectLoginAlert(page, NO_NOTES_REPO_WITH_ID);
  });

  test("a share that cannot be deleted stops before the notes repo until Try again", async ({
    page,
  }) => {
    await openSampleNotes(page);
    await shareNote(page);
    await fakeForge(page, FAKE_NATIVE_SAMPLE_NOTES_REPO_ID).failNext(
      "deleteShare",
      "Network",
    );
    await openDataSecurityAction(page, "Delete all data");

    const dialog = deleteDialog(page);
    await dialog.getByLabel("Passphrase").fill(SAMPLE.passphrase);
    await dialog.getByRole("button", { name: "Delete everything" }).click();

    await expect(
      dialog.getByRole("alert").getByText(dataDeletionSharesUnreachableMessage(0, 1)),
    ).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(await sessionRecordCount(page)).toBe(1);

    await dialog.getByRole("button", { name: "Try again" }).click();

    await expect(
      page.getByRole("status").filter({ hasText: DATA_DELETED_NOTICE }),
    ).toBeVisible({ timeout: 30_000 });
    await openNativeNotesRepo(page, SAMPLE_ID_DISPLAY, SAMPLE.passphrase);
    await expectLoginAlert(page, NO_NOTES_REPO_WITH_ID);
  });

  test("a notes repo deleted elsewhere shows the gone screen and can be removed from the device", async ({
    page,
  }) => {
    await openSampleNotes(page);
    await fakeForge(page, FAKE_NATIVE_SAMPLE_NOTES_REPO_ID).deleteNotesRepo();

    await page.getByRole("button", { name: "Refresh" }).click();

    await expect(
      page.getByRole("heading", { name: NOTES_REPO_GONE_TITLE }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Export notes" })).toBeVisible();
    await page.getByRole("button", { name: "Remove from this device" }).click();

    await expect(page.getByRole("radio", { name: "Open a notes repo" })).toBeVisible();
    expect(await sessionRecordCount(page)).toBe(0);
  });

  test("the gone screen exports only the notes this device holds and says how many were left out", async ({
    page,
  }) => {
    await page.goto("./");
    await openNativeNotesRepo(page, SAMPLE_ID_DISPLAY, SAMPLE.passphrase);
    await expectTree(page);
    await page.getByRole("treeitem", { name: "Welcome", exact: true }).click();
    await expect(page.locator(".cm-content")).toContainText("Notes stay private");
    await fakeForge(page, FAKE_NATIVE_SAMPLE_NOTES_REPO_ID).deleteNotesRepo();
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(
      page.getByRole("heading", { name: NOTES_REPO_GONE_TITLE }),
    ).toBeVisible();

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export notes" }).click();
    const files = unzipSync(await readFile(await (await downloadPromise).path()));

    expect(Object.keys(files).filter((name) => name.endsWith(".md"))).toEqual([
      "Welcome.md",
    ]);
    expect(strFromU8(files["Welcome.md"])).toContain("Notes stay private");
    await expect(
      page.getByRole("status").filter({
        hasText: notesRepoGoneLeftOutNotesMessage(5),
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("alert").filter({ hasText: EXPORT_FAILED_MESSAGE }),
    ).toHaveCount(0);
  });
});

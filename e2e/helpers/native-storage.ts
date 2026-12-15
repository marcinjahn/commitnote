import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { KEY_DERIVATION_TIMEOUT } from "../helpers";

/**
 * Creates a notes repo through the login screen and returns the notes repo ID
 * the screen shows, leaving the page on that step.
 */
export async function createNativeNotesRepo(
  page: Page,
  passphrase: string,
): Promise<string> {
  await page.getByRole("radio", { name: "Create a notes repo" }).check();
  await page.getByLabel("Create passphrase").fill(passphrase);
  await page.getByLabel("Repeat passphrase").fill(passphrase);
  await page.getByRole("button", { name: "Create notes repo" }).click();
  const id = page.getByRole("textbox", { name: "Notes repo ID" });
  await expect(id).toBeVisible({ timeout: KEY_DERIVATION_TIMEOUT });
  return id.inputValue();
}

export async function openNativeNotesRepo(
  page: Page,
  notesRepoId: string,
  passphrase: string,
  options: { rememberMe?: boolean } = {},
): Promise<void> {
  await page.getByRole("radio", { name: "Open a notes repo" }).check();
  await page.getByLabel("Notes repo ID").fill(notesRepoId);
  await page.getByLabel("Passphrase", { exact: true }).fill(passphrase);
  if (options.rememberMe) {
    await page.getByRole("checkbox", { name: "Remember me" }).check();
  }
  await page.getByRole("button", { name: "Open notes repo" }).click();
}

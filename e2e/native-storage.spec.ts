import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  KEY_DERIVATION_TIMEOUT,
  SAMPLE,
  expectEmptyNotesRepo,
  expectLoginAlert,
  expectTree,
  fakeForge,
  openNotes,
} from "./helpers";
import {
  createNativeNotesRepo,
  openNativeNotesRepo,
} from "./helpers/native-storage";
import { openSettings } from "./helpers/settings";
import { createLink, shareDialog } from "./helpers/sharing";
import { openRowMenu, openWelcome, treeItem } from "./helpers/tree";
import { FAKE_NATIVE_SAMPLE_NOTES_REPO_ID } from "../src/testing/fake-forge/fake-native-sample-id";
import {
  SERVICE_LIMIT_REACHED_MESSAGE,
  STORAGE_FULL_MESSAGE,
} from "../src/ui/browse/sync-messages";

test.use({ nativeStorage: true });

const SAMPLE_ID_DISPLAY = "7k3m-9q2x-5b8d-4f6h-1j0n-3p5r-7t9v";
const NOTES_REPO_ID_FORMAT =
  /^[0-9a-hjkmnp-tv-z]{4}(-[0-9a-hjkmnp-tv-z]{4}){6}$/;
const STRONG_PASSPHRASE = "violet anchor pepper tundra kayak";
const NOTE_TEXT = "Notes stay private even to the forge that hosts them.";

async function openSampleNotes(
  page: Page,
  options: { rememberMe?: boolean } = {},
): Promise<void> {
  await page.goto("./");
  await openNativeNotesRepo(
    page,
    SAMPLE_ID_DISPLAY,
    SAMPLE.passphrase,
    options,
  );
  await expectTree(page);
}

async function typeIntoWelcome(page: Page, text: string): Promise<void> {
  await openWelcome(page);
  await page.getByRole("textbox", { name: "Note editor" }).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

test("the picker offers Native storage first and selects it", async ({
  page,
}) => {
  await page.goto("./");

  await expect(page.getByRole("group", { name: "Storage" })).toBeVisible();
  await expect(
    page.getByRole("group", { name: "Storage" }).locator("label"),
  ).toHaveText(["Native storage", "GitHub", "Fakelab"]);
  await expect(page.getByRole("radio", { name: "Native storage" })).toBeChecked();
  await expect(
    page.getByText("Encrypted markdown notes that only you can read."),
  ).toBeVisible();
  await expect(page.getByLabel("Access token")).toHaveCount(0);
});

for (const { width, layout } of [
  { width: 1280, layout: "share one row" },
  { width: 320, layout: "stack full-width" },
] as const) {
  test(`at ${width} px wide the storage options ${layout} inside the login card`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("./");

    const card = (await page.locator(".login-card").boundingBox())!;
    const options = page.getByRole("group", { name: "Storage" }).locator("label");
    await expect(options).toHaveCount(3);
    const boxes = await Promise.all(
      (await options.all()).map(async (option) => (await option.boundingBox())!),
    );
    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
      expect(Math.abs(box.width - boxes[0]!.width)).toBeLessThanOrEqual(1);
    }
    const rows = new Set(boxes.map((box) => Math.round(box.y))).size;
    expect(rows).toBe(layout === "share one row" ? 1 : boxes.length);
  });
}

test("a returning GitHub user finds GitHub selected", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("commitnote.provider", "github"),
  );
  await page.goto("./");

  await expect(page.getByRole("radio", { name: "GitHub" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "Native storage" })).not.toBeChecked();
  await expect(page.getByLabel("Access token")).toBeVisible();
});

test("creating a notes repo shows its ID once", { tag: "@mobile" }, async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("./");

  const id = await createNativeNotesRepo(page, STRONG_PASSPHRASE);

  expect(id).toMatch(NOTES_REPO_ID_FORMAT);
  await expect(
    page.getByRole("note").filter({ hasText: "your notes cannot be recovered" }),
  ).toBeVisible();
  const idField = page.getByRole("textbox", { name: "Notes repo ID" });
  await expect(idField).toHaveAttribute("autocomplete", "username");
  await expect(
    page.locator("form", { has: idField }).locator("input[type=password]"),
  ).toHaveAttribute("autocomplete", "new-password");

  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Copied." })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);

  await page.getByRole("button", { name: "Continue" }).click();
  await expectEmptyNotesRepo(page);
});

test("opening a notes repo with its ID and passphrase", { tag: "@mobile" }, async ({
  page,
}) => {
  await page.goto("./");
  await page.getByRole("radio", { name: "Open a notes repo" }).check();
  await expect(page.getByLabel("Notes repo ID")).toHaveAttribute(
    "autocomplete",
    "username",
  );
  await expect(page.getByLabel("Passphrase", { exact: true })).toHaveAttribute(
    "autocomplete",
    "current-password",
  );

  await openNativeNotesRepo(page, SAMPLE_ID_DISPLAY, SAMPLE.passphrase);

  await expectTree(page);
  await expect(treeItem(page, "Welcome")).toBeVisible();
});

test("an unknown or malformed notes repo ID is reported on the ID field", async ({
  page,
}) => {
  const UNKNOWN = "No notes repo has this ID. Check the ID and try again.";
  await page.goto("./");

  await openNativeNotesRepo(
    page,
    "2222-3333-4444-5555-6666-7777-8888",
    SAMPLE.passphrase,
  );
  await expectLoginAlert(page, UNKNOWN);
  await expect(page.getByLabel("Notes repo ID")).toBeFocused();

  await page.getByLabel("Notes repo ID").fill("not an id");
  await page.getByRole("button", { name: "Open notes repo" }).click();
  await expectLoginAlert(page, UNKNOWN);
});

test("a wrong passphrase is reported and cleared", async ({ page }) => {
  await page.goto("./");

  await openNativeNotesRepo(page, SAMPLE_ID_DISPLAY, "not the passphrase");

  await expectLoginAlert(page, "Wrong passphrase.");
  const passphrase = page.getByLabel("Passphrase", { exact: true });
  await expect(passphrase).toHaveValue("");
  await expect(passphrase).toBeFocused();
});

test("a remembered session opens the notes again after a reload", async ({
  page,
}) => {
  await openSampleNotes(page, { rememberMe: true });

  await page.reload();

  await expectTree(page);
  await expect(page.getByRole("radio")).toHaveCount(0);
});

test("the sidebar shows the notes repo ID and copies it", async ({
  page,
  context,
  isMobile,
}) => {
  test.skip(isMobile, "the notes repo ID is shown in the desktop sidebar");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openSampleNotes(page);

  await expect(page.locator(".sidebar-footer")).toContainText(SAMPLE_ID_DISPLAY);
  await page.getByRole("button", { name: "Copy notes repo ID" }).click();

  await expect(page.getByText("Notes repo ID copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    SAMPLE_ID_DISPLAY,
  );
});

test("Settings shows the notes repo ID and copies it", { tag: "@mobile" }, async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openSampleNotes(page);

  const dialog = await openSettings(page);
  const row = dialog.locator(".setting-row", { hasText: "Notes repo ID" });
  await expect(row).toContainText(SAMPLE_ID_DISPLAY);
  await expect(row).toContainText("Keep the ID private.");
  await row.getByRole("button", { name: "Copy notes repo ID" }).click();

  await expect(page.getByText("Notes repo ID copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    SAMPLE_ID_DISPLAY,
  );
});

test("Settings of a GitHub session has no notes repo ID", async ({ page }) => {
  await openNotes(page);

  const dialog = await openSettings(page);

  await expect(dialog.getByText("Notes repo ID")).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Copy notes repo ID" }),
  ).toHaveCount(0);
});

test("a shared note opens in the viewer from its link", async ({ page }) => {
  await openSampleNotes(page);
  await openRowMenu(page, "Welcome");
  await page.getByRole("menuitem", { name: "Share…" }).click();

  const dialog = shareDialog(page);
  await expect(dialog).toBeVisible();
  const dialogText = (await dialog.innerText()).toLowerCase();
  for (const word of ["token", "gist", "snippet", "permission"]) {
    expect(dialogText).not.toContain(word);
  }
  const link = await createLink(page);
  expect(link).toContain("#share=1.cn.");

  const viewer = await page.context().newPage();
  await viewer.goto(link);
  await expect(
    viewer.getByRole("heading", { name: "Welcome", level: 1 }).first(),
  ).toBeVisible({ timeout: KEY_DERIVATION_TIMEOUT });
  await expect(viewer.getByText(NOTE_TEXT)).toBeVisible();
});

test.describe("blocked saves", () => {
  for (const [kind, message] of [
    ["ServiceLimitReached", SERVICE_LIMIT_REACHED_MESSAGE],
    ["StorageFull", STORAGE_FULL_MESSAGE],
  ] as const) {
    test(`${kind} keeps the edit and tells the user`, async ({ page }) => {
      await openSampleNotes(page);
      await fakeForge(page, FAKE_NATIVE_SAMPLE_NOTES_REPO_ID).failNext(
        "commit",
        kind,
      );

      await typeIntoWelcome(page, " kept on this device");

      await expect(
        page.getByRole("group").filter({ hasText: message }),
      ).toBeVisible({ timeout: 10_000 });
      await expect(
        page.getByRole("textbox", { name: "Note editor" }),
      ).toContainText("kept on this device");
    });
  }
});

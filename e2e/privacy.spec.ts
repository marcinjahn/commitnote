import { test, expect, FAKE_ANALYTICS_ORIGIN } from "./fixtures";
import { expectNoA11yViolations } from "./helpers/a11y";

test("the landing footer links to the privacy notice", async ({ page }) => {
  await page.goto("/");

  await page
    .locator(".site-footer")
    .getByRole("link", { name: "Privacy" })
    .click();

  await expect(page).toHaveURL(/\/privacy\.html$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
});

test("the privacy notice is complete and carries no draft text", async ({
  page,
}) => {
  await page.goto("/privacy.html");

  const article = page.locator("article.prose");
  await expect(article).toContainText(/Last updated: \d{1,2} [A-Z][a-z]+ \d{4}/);
  for (const name of [
    "Who runs commitnote",
    "The app with Native storage",
    "Deleting your data",
  ]) {
    await expect(
      article.getByRole("heading", { level: 2, name }),
    ).toBeVisible();
  }
  const text = (await article.textContent()) ?? "";
  expect(text).not.toContain("[");
  expect(await page.locator("body").textContent()).not.toContain(
    "Notes for the owner",
  );
});

test("the privacy notice contacts only its own origin and has no CSP violations", async ({
  page,
  analyticsRequests,
}) => {
  const origins = new Set<string>();
  const messages: string[] = [];
  page.on("request", (request) => {
    origins.add(new URL(request.url()).origin);
  });
  page.on("console", (message) => messages.push(message.text()));

  await page.goto("/privacy.html");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
  await page.waitForLoadState("networkidle");

  expect([...origins]).toEqual([new URL(page.url()).origin]);
  expect(origins.has(FAKE_ANALYTICS_ORIGIN)).toBe(false);
  expect(analyticsRequests).toEqual([]);
  expect(messages.filter((m) => m.includes("Content Security Policy"))).toEqual(
    [],
  );
});

test(
  "the privacy notice has no accessibility violations",
  { tag: "@mobile" },
  async ({ page }) => {
    await page.goto("/privacy.html");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
    await expectNoA11yViolations(page, "landing");
  },
);

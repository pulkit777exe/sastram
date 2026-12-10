import { test, expect } from "@playwright/test";

test.use({ storageState: { cookies: [], origins: [] } });

test("landing page supports keyboard navigation and boots its theme under CSP", async ({ page }) => {
  const response = await page.goto("/");
  const headers = response.headers();
  const csp = headers["content-security-policy"] ?? headers["content-security-policy-report-only"];
  const nonce = csp?.match(/'nonce-([^']+)'/)?.[1];
  expect(nonce).toBeTruthy();
  const themeScript = page.locator("script").filter({ hasText: '"sastram-theme"' }).first();
  expect(await themeScript.evaluate((script) => script.nonce)).toBe(nonce);

  const skipLink = page.getByRole("link", { name: "Skip to main content" });
  await page.keyboard.press("Tab");
  await expect(skipLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
  await expect(page.locator('video[aria-label="Sastram product demo"]')).toHaveJSProperty("controls", true);
});

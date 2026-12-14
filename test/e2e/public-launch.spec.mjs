import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test.use({ storageState: { cookies: [], origins: [] } });

// Axe gates structural WCAG 2.0/2.1 A+AA regressions on key pages. Known debt excluded:
// - color-contrast: muted ink tokens pending a design-token contrast audit (palette decision, not a markup fix).
const AXE_EXCLUDED_RULES = new Set(["color-contrast"]);
const axeFailures = (violations) => violations.filter((v) => !AXE_EXCLUDED_RULES.has(v.id));

test("landing page supports keyboard navigation and boots its theme under CSP", async ({ page }) => {
  const response = await page.goto("/");
  const headers = response.headers();
  const csp = headers["content-security-policy"] ?? headers["content-security-policy-report-only"];
  const nonce = csp?.match(/'nonce-([^']+)'/)?.[1];
  expect(nonce).toBeTruthy();
  const themeNonce = await page.locator("script").evaluateAll((scripts) =>
    scripts.find((script) => !script.type && script.textContent?.includes('"sastram-theme"'))?.nonce
  );
  expect(themeNonce).toBe(nonce);

  const skipLink = page.getByRole("link", { name: "Skip to main content" });
  await page.keyboard.press("Tab");
  await expect(skipLink).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
  await expect(page.locator('video[aria-label="Sastram product demo"]')).toHaveJSProperty("controls", true);
});

test("landing page has no axe WCAG 2.0/2.1 A+AA violations (excl. known color-contrast debt)", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1").first()).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  const failures = axeFailures(results.violations);
  expect(failures, JSON.stringify(failures, null, 2)).toEqual([]);
});

test("guest requests can load landing media and the advertised sitemap", async ({ request }) => {
  const asset = await request.get("/sastram-video-light.mp4", { maxRedirects: 0 });
  expect(asset.status()).toBe(200);
  expect(asset.headers()["content-type"]).toContain("video/mp4");

  const robots = await request.get("/robots.txt");
  expect(await robots.text()).toContain("/sitemap-index.xml");
  const sitemap = await request.get("/sitemap-index.xml", { maxRedirects: 0 });
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()["content-type"]).toContain("application/xml");
  expect(await sitemap.text()).toContain("/sitemap/static.xml");
  const segment = await request.get("/sitemap/static.xml", { maxRedirects: 0 });
  expect(segment.status()).toBe(200);
  expect(segment.headers()["content-type"]).toContain("application/xml");
});

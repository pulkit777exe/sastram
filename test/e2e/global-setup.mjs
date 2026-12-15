import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";

const PORT = process.env.E2E_PORT || "3000";
const BASE_URL = process.env.E2E_BASE_URL || `http://localhost:${PORT}`;
const TEST_EMAIL = process.env.E2E_TEST_EMAIL || "test@sastram.dev";
const TEST_PASSWORD = process.env.E2E_TEST_PASSWORD || "TestPassword123!";
const TEST_NAME = process.env.E2E_TEST_NAME || "E2E Test User";

function formatError(err) {
  if (err instanceof Error) return err.message;
  return String(err);
}

// Same fail-closed assertion as the seed scripts: before spawning any seed,
// the resolved DATABASE_URL must be a local *_test database and we must not
// be in production. Never include the raw URL (it may contain credentials).
function assertLocalTestDatabase(rawUrl) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("[global-setup] Refusing to seed: NODE_ENV=production is not allowed for e2e seeds.");
  }
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("[global-setup] Refusing to seed: DATABASE_URL is not a valid URL.");
  }
  const hostname = url.hostname || "";
  const dbName = url.pathname.replace(/^\//, "").replace(/\/+$/, "");
  if (hostname !== "localhost" && hostname !== "127.0.0.1") {
    throw new Error(
      `[global-setup] Refusing to seed: DATABASE_URL hostname must be localhost or 127.0.0.1 (got '${hostname || "empty"}').`
    );
  }
  if (!dbName.endsWith("_test")) {
    throw new Error(
      `[global-setup] Refusing to seed: DATABASE_URL database name must end with '_test' (got '${dbName || "empty"}').`
    );
  }
}

async function run(_config) {
  const seedEnv = {
    ...process.env,
    DATABASE_URL:
      process.env.DATABASE_URL ??
      "postgresql://postgres:postgres@localhost:5432/sastram_test",
    E2E_TEST_EMAIL: TEST_EMAIL,
    E2E_TEST_PASSWORD: TEST_PASSWORD,
    E2E_TEST_NAME: TEST_NAME
  };

  assertLocalTestDatabase(seedEnv.DATABASE_URL);

  for (const script of ["scripts/seed-test-user.ts", "scripts/seed-e2e-thread.ts"]) {
    try {
      execFileSync("bun", [script], {
        cwd: process.cwd(),
        stdio: "inherit",
        env: seedEnv
      });
    } catch (err) {
      // Fatal: a missing seed would otherwise surface later as a misleading
      // sign-in failure. Fail the e2e setup here with the real cause.
      throw new Error(
        `[global-setup] Seed step failed (${script}): ${formatError(err)}. ` +
          "Refusing to continue without seeded test data. " +
          "Hint: verify DATABASE_URL, DB reachability, and that migrations are applied (`bun run db:deploy`)."
      );
    }
  }

  const browser = await chromium.launch();
  const context = await browser.newContext();

  let res;
  try {
    res = await context.request.post(`${BASE_URL}/api/auth/sign-in/email`, {
      headers: {
        Origin: BASE_URL,
        Referer: `${BASE_URL}/login`,
        "Content-Type": "application/json"
      },
      data: { email: TEST_EMAIL, password: TEST_PASSWORD }
    });
  } catch (err) {
    await browser.close();
    throw new Error(
      `[global-setup] Sign-in request failed before receiving a response (${BASE_URL}/api/auth/sign-in/email): ${formatError(err)}. ` +
        "Hint: ensure the app server is running/reachable at E2E_BASE_URL (or E2E_PORT), and that DB/env are configured."
    );
  }

  if (res.status() !== 200) {
    const body = await res.text();
    await browser.close();
    throw new Error(
      `[global-setup] Sign-in failed (step: POST /api/auth/sign-in/email) with status ${res.status()} at ${BASE_URL}. ` +
        `Response: ${body}. ` +
        "Hint: ensure the server is running, DATABASE_URL points to the intended test DB, migrations/seeds ran, " +
        "and E2E_TEST_EMAIL/E2E_TEST_PASSWORD match a seeded user (defaults: test@sastram.dev / TestPassword123!)."
    );
  }

  const authDir = `${process.cwd()}/test/e2e/.auth`;
  await import("node:fs").then((fs) => fs.mkdirSync(authDir, { recursive: true }));
  await context.storageState({ path: `${authDir}/user.json` });

  const warmupRoutes = [
    "/dashboard/sai-search",
    "/dashboard/threads",
    "/dashboard/collections",
    "/dashboard",
    "/thread/new-thread-9849b823-5fe6-4f1a-88e0-78178fd06a1d"
  ];
  for (const route of warmupRoutes) {
    try {
      const res2 = await context.request.get(`${BASE_URL}${route}`);
      console.log(`[global-setup] warm ${route} \u2192 ${res2.status()}`);
    } catch (err) {
      console.warn(`[global-setup] warm ${route} failed (continuing): ${formatError(err)}`);
    }
  }

  await browser.close();
  console.log(`[global-setup] Authenticated storage state written for ${TEST_EMAIL} via ${BASE_URL}.`);
}

var global_setup_default = run;
export { global_setup_default as default };

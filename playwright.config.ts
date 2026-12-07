import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.E2E_PORT || '3000';
const BASE_URL = process.env.E2E_BASE_URL || `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './test/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    storageState: 'test/e2e/.auth/user.json',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // Assumes a Next.js dev server is already running (or point E2E_BASE_URL to a live server).
  // To manage the server automatically, set E2E_MANAGE_SERVER=true.
  // Defaults to `bun run dev:next` (Next only) — the plain `dev` script also
  // boots the local QStash emulator, which e2e does not need (no QStash
  // credentials → jobs run inline anyway). Override with E2E_SERVER_COMMAND.
  webServer: process.env.E2E_MANAGE_SERVER
    ? {
        command: process.env.E2E_SERVER_COMMAND ?? 'bun run dev:next',
        url: BASE_URL,
        reuseExistingServer: true,
        timeout: 120_000,
      }
    : undefined,
  globalSetup: './test/e2e/global-setup.mjs',
});

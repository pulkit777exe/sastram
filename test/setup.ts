import { config } from 'dotenv';
// NOTE: global-jsdom is no longer registered here. Vitest runs tests in the
// node environment by default; DOM tests opt in per-file with a
// `// @vitest-environment jsdom` docblock at the top of the file.

// Override the ambient env: `bun run` may auto-load `.env` (production/Neon
// values) before the test setup runs. Tests must use `.env.test` exclusively.
config({ path: '.env.test', override: true });

// Default NODE_ENV for the suite: several tests save/restore NODE_ENV and
// assigning `undefined` back coerces to the string "undefined", which then
// fails env validation in unrelated tests. Pinning a valid default here
// makes every save/restore cycle round-trip a valid enum value.
(process.env as Record<string, string | undefined>).NODE_ENV ??= 'test';

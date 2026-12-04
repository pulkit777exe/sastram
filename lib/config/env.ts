import { z } from 'zod';

// KISS: named helper for boolean coercion — avoids inline one-liner transforms
function toBool(v: unknown): boolean {
  return v === true || v === 'true' || v === '1';
}

const pairFields = [
  ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'],
  ['QSTASH_URL', 'QSTASH_TOKEN'],
  ['QSTASH_CURRENT_SIGNING_KEY', 'QSTASH_NEXT_SIGNING_KEY'],
  ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'],
  ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
] as const;

const serverEnvSchema = z.object({
  DATABASE_URL: z.url('DATABASE_URL must be a valid URL'),
  DATABASE_URL_UNPOOLED: z.url('DATABASE_URL_UNPOOLED must be a valid URL').optional(),
  UPSTASH_REDIS_REST_URL: z.url('UPSTASH_REDIS_REST_URL must be a valid URL').optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.string().url('BETTER_AUTH_URL must be a valid URL'),
  BETTER_AUTH_API_KEY: z.string().optional(),
  BETTER_AUTH_API_URL: z.string().url('BETTER_AUTH_API_URL must be a valid URL').optional(),
  BETTER_AUTH_KV_URL: z.string().url('BETTER_AUTH_KV_URL must be a valid URL').optional(),
  BETTER_AUTH_IDENTIFY_URL: z.string().url('BETTER_AUTH_IDENTIFY_URL must be a valid URL').optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_ADMIN_ID: z.string().optional(),
  GOOGLE_ADMIN_SECRET: z.string().optional(),
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  BLOB_URL: z.string().url('BLOB_URL must be a valid URL').optional(),
  RESEND_API_KEY: z.string().min(1, 'RESEND_API_KEY is required'),
  RESEND_FROM: z.string().default('Sastram <noreply@example.com>'),
  RESEND_TEMPLATE_OTP: z.string().min(1, 'RESEND_TEMPLATE_OTP is required'),
  RESEND_TEMPLATE_INVITATION: z.string().min(1, 'RESEND_TEMPLATE_INVITATION is required'),
  RESEND_TEMPLATE_THREAD_SUMMARY: z.string().min(1, 'RESEND_TEMPLATE_THREAD_SUMMARY is required'),
  RESEND_TEMPLATE_PASSWORD_RESET: z.string().min(1, 'RESEND_TEMPLATE_PASSWORD_RESET is required'),
  RESEND_TEMPLATE_WELCOME: z.string().min(1, 'RESEND_TEMPLATE_WELCOME is required'),
  GEMINI_API_KEY: z.string().optional(),
  AI_PROVIDER: z.enum(['gemini', 'openai']).default('gemini'),
  CRON_SECRET: z.string().min(32, 'CRON_SECRET must be at least 32 characters').optional(),
  QSTASH_DEV: z.union([z.boolean(), z.enum(['true', 'false', '1', '0'])]).transform(toBool).default(false),
  QSTASH_URL: z.string().url('QSTASH_URL must be a valid URL').optional(),
  QSTASH_TOKEN: z.string().optional(),
  QSTASH_CURRENT_SIGNING_KEY: z.string().optional(),
  QSTASH_NEXT_SIGNING_KEY: z.string().optional(),
  QSTASH_DAILY_CAP: z.coerce.number().int().positive().default(450),
  RATE_LIMIT_ENABLED: z.union([z.boolean(), z.enum(['true', 'false', '1', '0'])]).transform(toBool).default(true),
  // Speculative follow-up search warming burns Exa/Tavily/Gemini credits for
  // queries nobody may read. Off by default; enable only when the budget is
  // deliberate.
  QUERY_WARMING_ENABLED: z.union([z.boolean(), z.enum(['true', 'false', '1', '0'])]).transform(toBool).default(false),
  // Fail safe by default in production; local development opts out so tests
  // and offline work do not call a provider.
  CONTENT_MODERATION_ENABLED: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .transform(toBool)
    .default(process.env.NODE_ENV === 'production'),
  SENTRY_DSN: z.string().optional(),
  SENTRY_ORG: z.string().optional(),
  SENTRY_PROJECT: z.string().optional(),

  // Optional abuse/legal intake contact (external mailbox/form). No SLA/guarantee.
  ABUSE_CONTACT_EMAIL: z.string().email().optional(),
  ABUSE_CONTACT_URL: z.string().url().optional(),
  SENTRY_AUTH_TOKEN: z.string().optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  MAX_FILE_UPLOAD_MB: z.coerce.number().int().positive().default(10),
  MODERATION_CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.7),
  MAX_MESSAGES_PER_MINUTE: z.coerce.number().int().positive().default(20),
  MAX_MESSAGES_PER_HOUR: z.coerce.number().int().positive().default(200),
  AI_ANALYSIS_MESSAGE_LIMIT: z.coerce.number().int().positive().default(200),
  GEMINI_FLASH_MODEL: z.string().default('gemini-3.6-flash'),
  GEMINI_PRO_MODEL: z.string().default('gemini-2.5-flash'),
  GEMINI_LITE_MODEL: z.string().default('gemini-3.1-flash-lite'),
  GEMINI_SEARCH_MODEL: z.string().default('gemini-3.1-flash-lite'),
  OPENAI_MODEL: z.string().default('gpt-4o'),
  OPENAI_API_KEY: z.string().optional(),
  SASTRAM_EXA_KEY: z.string().optional(),
  SASTRAM_TAVILY_KEY: z.string().optional(),
  SASTRAM_GEMINI_KEY: z.string().optional(),
  HOSTNAME: z.string().default('localhost'),
  PORT: z.coerce.number().int().positive().default(3000),
}).superRefine((data, ctx) => {
  // Half-configured integrations are worse than absent ones: they can boot
  // successfully and then fail at the first request/job. Reject them at the
  // single environment seam instead of scattering checks across services.
  for (const [first, second] of pairFields) {
    const hasFirst = Boolean(data[first]);
    const hasSecond = Boolean(data[second]);
    if (hasFirst === hasSecond) continue;

    ctx.addIssue({
      code: 'custom',
      path: [hasFirst ? second : first],
      message: `${first} and ${second} must be configured together`,
    });
  }

  // Publishing to QStash is useless without the signing keys that let the
  // receiver verify deliveries. Require the full set at boot instead of
  // accepting every job and then rejecting every webhook at runtime.
  // QSTASH_DEV runs work inline, so publish credentials cannot be used and the
  // keys are not needed until the deployment switches back to real QStash.
  const hasQstashPublishCredentials = !data.QSTASH_DEV && Boolean(data.QSTASH_URL || data.QSTASH_TOKEN);
  if (hasQstashPublishCredentials) {
    for (const signingKey of ['QSTASH_CURRENT_SIGNING_KEY', 'QSTASH_NEXT_SIGNING_KEY'] as const) {
      if (!data[signingKey]) {
        ctx.addIssue({
          code: 'custom',
          path: [signingKey],
          message: `${signingKey} is required when QSTASH_URL/QSTASH_TOKEN are configured`,
        });
      }
    }
  }

  // QSTASH_DEV makes the queue run inline; it must never be enabled in a
  // production deployment where jobs need to outlive the request. `next build`
  // also sets NODE_ENV=production while loading the local developer `.env`
  // (which legitimately enables QSTASH_DEV), so only enforce this at runtime.
  const isProductionRuntime =
    process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build';
  if (isProductionRuntime && data.QSTASH_DEV) {
    ctx.addIssue({
      code: 'custom',
      path: ['QSTASH_DEV'],
      message: 'QSTASH_DEV must be false in production',
    });
  }
});

const fullyClientSafeSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  NEXT_PUBLIC_APP_URL: z.string().url('NEXT_PUBLIC_APP_URL must be a valid URL').optional().default('http://localhost:3000'),
  NEXT_PUBLIC_BETTER_AUTH_IDENTIFY_URL: z
    .string()
    .url('NEXT_PUBLIC_BETTER_AUTH_IDENTIFY_URL must be a valid URL')
    .optional(),
  NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .transform(toBool)
    .default(true),
  // Browser Sentry must use a public DSN: Next only inlines NEXT_PUBLIC_*.
  NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type ClientEnv = z.infer<typeof fullyClientSafeSchema>;
export type FullyClientSafeEnv = ClientEnv;
export type MergedEnv = ServerEnv & Pick<ClientEnv, 'NODE_ENV' | 'NEXT_PUBLIC_APP_URL'>;

function formatIssues(validationError: z.ZodError): string {
  return validationError.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`).join('\n');
}

// Client bundles can't throw on a bad env — degrade to whatever parsed.
export const clientEnv: FullyClientSafeEnv = (() => {
  const parseResult = fullyClientSafeSchema.safeParse(process.env);
  if (!parseResult.success) {
    return {} as FullyClientSafeEnv;
  }
  return parseResult.data;
})();

let serverEnvCache: ServerEnv | null = null;export function getServerEnv(): ServerEnv {
  if (serverEnvCache !== null) return serverEnvCache;

  const parseResult = serverEnvSchema.safeParse(process.env);
  if (!parseResult.success) {
    throw new Error(
      `Environment validation failed:\n${formatIssues(parseResult.error)}\n\n` +
        'Please check your .env file and ensure all required variables are set.'
    );
  }

  serverEnvCache = parseResult.data;
  return serverEnvCache;
}

export function validateEnv() {
  return serverEnvSchema.safeParse(process.env);
}

// Lazy proxies: importing `clientEnv` on the client must NOT trigger server validation.
// `env.ts:116` previously called `getServerEnv()` at module evaluation, so any
// client import (e.g. `view-transitions.ts -> clientEnv`) crashed with the
// DATABASE_URL errors seen in the dashboard.
export const serverEnv: ServerEnv = new Proxy({} as ServerEnv, {
  get(_target, prop) {
    return (getServerEnv() as unknown as Record<string | symbol, unknown>)[prop] as never;
  },
  has(_target, prop) {
    return prop in getServerEnv();
  },
  ownKeys() {
    return Reflect.ownKeys(getServerEnv());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getServerEnv(), prop);
  },
});

export const env: MergedEnv = new Proxy({} as MergedEnv, {
  get(_target, prop) {
    return (getEnv() as unknown as Record<string | symbol, unknown>)[prop] as never;
  },
  has(_target, prop) {
    return prop in getEnv();
  },
  ownKeys() {
    return Reflect.ownKeys(getEnv());
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getEnv(), prop);
  },
});

let mergedEnvCache: MergedEnv | null = null;
export function getEnv(): MergedEnv {
  if (mergedEnvCache !== null) return mergedEnvCache;

  const clientParseResult = fullyClientSafeSchema.safeParse(process.env);
  if (!clientParseResult.success) {
    throw new Error(
      `Environment validation failed (client subset):\n${formatIssues(clientParseResult.error)}\n\n` +
        'Please check your .env file.'
    );
  }

  mergedEnvCache = {
    ...getServerEnv(),
    NODE_ENV: clientParseResult.data.NODE_ENV,
    NEXT_PUBLIC_APP_URL: clientParseResult.data.NEXT_PUBLIC_APP_URL,
  };
  return mergedEnvCache;
}

/**
 * Test-only seam: drops the validated-env caches so tests that mutate
 * `process.env` (credential rotation, cron-secret cases) see fresh values.
 * Production code must never call this — config is intentionally
 * read-once-per-process.
 */
export function resetEnvCache(): void {
  serverEnvCache = null;
  mergedEnvCache = null;
}
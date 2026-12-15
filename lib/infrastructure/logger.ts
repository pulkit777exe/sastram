import crypto from 'crypto';
import pino from 'pino';
import { getRequestId } from '@/lib/observability/request-context';

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const isDevelopment = process.env.NODE_ENV === 'development';

export function generateRequestId(): string {
  return `req_${crypto.randomBytes(12).toString('base64url')}`;
}

// Correlation ids can arrive from a client/proxy. Accept only an opaque token
// so log lines and response headers cannot be forged with control characters.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export function normalizeRequestId(candidate: string | null | undefined): string {
  return candidate && REQUEST_ID_PATTERN.test(candidate) ? candidate : generateRequestId();
}

const REDACTED = '[REDACTED]';

// --- Scrub patterns (named + commented for auditability) ---

// Secret-looking keys: any key containing one of these substrings → redact entire value.
// Keep list explicit so new secret types are easy to add.
// Uses simple includes() checks instead of a dense regex — each keyword is visible.
const SECRET_KEYWORDS = [
  'secret',
  'token',
  'password',
  'apikey',
  'api_key',
  'authorization',
  'cookie',
  'signature',
  'set-cookie',
  'session',
  'sessions',
  'private',
  'credential',
  'cred',
];

// Matches addresses on their own or embedded in a log message such as
// "Queued email job for user@example.com". Masked, not dropped, so login
// flows stay debuggable.
const EMAIL_ANYWHERE_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/g;

// JWT-like token pattern: three dot-separated base64url segments (header.payload.signature)
// Each segment has a minimum length to avoid false positives on short strings
const JWT_LIKE_RE = /^[A-Za-z0-9_\-]{24,}\.[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{20,}$/;
const LONG_OPAQUE_RE = JWT_LIKE_RE; // alias — keeps existing tests/code working

// Bearer token pattern: "Bearer <token>" with at least 8 chars — Authorization header scrubbing
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9_\-\.]{8,}/gi;
const BEARER_RE = BEARER_TOKEN_RE; // alias — keeps existing code working

function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return email;
  const localPart = email.slice(0, at);
  const domainPart = email.slice(at);
  const firstChar = localPart[0] ?? '';
  const maskedLength = Math.max(localPart.length - 1, 1);
  const masked = '*'.repeat(maskedLength);
  return `${firstChar}${masked}${domainPart}`;
}

function isSecretKey(key: string): boolean {
  const lower = key.toLowerCase();
  for (const keyword of SECRET_KEYWORDS) {
    if (lower.includes(keyword)) return true;
  }
  return false;
}

function isLongOpaqueToken(value: string): boolean {
  return LONG_OPAQUE_RE.test(value);
}

function scrubString(value: string): string {
  const withoutBearer = value.replace(BEARER_RE, 'Bearer [REDACTED]');

  if (isLongOpaqueToken(withoutBearer)) {
    return REDACTED;
  }

  return withoutBearer.replace(EMAIL_ANYWHERE_RE, maskEmail);
}

// Nothing reaches console without passing through here — logs end up in Vercel/Sentry,
// so tokens, cookies and raw email addresses must never survive the trip.
export function scrub(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return scrubString(value);
  }

  if (typeof value !== 'object') {
    return value;
  }

  const isCircular = seen.has(value);
  if (isCircular) {
    return '[Circular]';
  }
  seen.add(value);

  // Error name/message/stack (and cause) are non-enumerable, so the generic
  // Object.entries traversal below would silently drop them to `{}`.
  if (value instanceof Error) {
    return scrubObject(errorRecord(value), seen);
  }

  if (Array.isArray(value)) {
    return scrubArray(value, seen);
  }

  return scrubObject(value as Record<string, unknown>, seen);
}

// Raw (unscrubbed) record for an Error; callers run it through scrubObject /
// scrub so message/stack get the same email/Bearer/JWT redaction as any string.
function errorRecord(value: Error): Record<string, unknown> {
  const record: Record<string, unknown> = { name: value.name, message: value.message };
  if (typeof value.stack === 'string') {
    record.stack = value.stack;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'name' || key === 'message' || key === 'stack') continue;
    record[key] = entry;
  }
  if ('cause' in value && !Object.prototype.propertyIsEnumerable.call(value, 'cause')) {
    record.cause = (value as Error & { cause?: unknown }).cause;
  }
  return record;
}

function scrubArray(items: unknown[], seen: WeakSet<object>): unknown[] {
  return items.map((item) => scrub(item, seen));
}

function scrubObject(record: Record<string, unknown>, seen: WeakSet<object>): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(record)) {
    const isSecret = isSecretKey(key);
    if (isSecret) {
      result[key] = REDACTED;
      continue;
    }

    const isMetadata = key === 'metadata' && entry !== null && typeof entry === 'object';
    if (isMetadata) {
      result[key] = scrub(entry, seen);
      continue;
    }

    result[key] = scrub(entry, seen);
  }

  return result;
}

export function safeContext(args: unknown[]): unknown {
  if (args.length === 0) return {};
  try {
    const merged: Record<string, unknown> = {};
    for (const arg of args) {
      if (arg instanceof Error) {
        // Bare Error arg (logger.error(msg, err)): for-in would skip its
        // non-enumerable fields, so merge the serialized record instead.
        // The final scrub(merged) below still redacts message/stack.
        Object.assign(merged, errorRecord(arg));
        continue;
      }
      if (arg && typeof arg === 'object') {
        const record = arg as Record<string, unknown>;
        for (const key in record) {
          if (Object.prototype.hasOwnProperty.call(record, key)) {
            merged[key] = record[key];
          }
        }
      }
    }
    return scrub(merged);
  } catch {
    return '[unserializable context]';
  }
}

function configuredLevel(): LogLevel {
  const raw = process.env.LOG_LEVEL;
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
    return raw;
  }
  return isDevelopment ? 'debug' : 'info';
}

// Values reaching pino have already passed through `scrub`/`safeContext`.
// Scrubbing again in the serializer is idempotent for those values and also
// covers raw Error instances passed under an `err` key: `scrub(Error)` runs
// the `errorRecord` serialization + redaction above.
function serializeErr(value: unknown): unknown {
  return scrub(value);
}

const pinoLogger = pino({
  level: configuredLevel(),
  base: {},
  timestamp: pino.stdTimeFunctions.isoTime,
  serializers: { err: serializeErr },
  // Preserves the previous AsyncLocalStorage request-id injection.
  mixin: () => {
    const requestId = getRequestId();
    return requestId ? { requestId } : {};
  },
});
// Default destination is process.stdout (synchronous SonicBoom in Node);
// no worker transport / pretty printer is configured.

class Logger {
  private log(level: LogLevel, message: string, ...args: unknown[]) {
    // The message is often interpolated (e.g. recipients, thread titles), so
    // it must go through the same scrubber as structured context. A bare
    // Error arg is routed under `err` so pino's err serializer applies.
    const scrubbedMessage = scrubString(message);
    const context = safeContext(args.map((arg) => (arg instanceof Error ? { err: arg } : arg)));
    // Pino object keys win over the mixin, so restore the previous
    // overwrite semantics for an explicit context `requestId`.
    const requestId = getRequestId();
    if (requestId && context && typeof context === 'object') {
      (context as Record<string, unknown>).requestId = requestId;
    }
    const obj: Record<string, unknown> =
      context && typeof context === 'object' && Object.keys(context).length > 0
        ? (context as Record<string, unknown>)
        : context && typeof context !== 'object'
          ? { context }
          : {};
    // Call through pinoLogger so its methods keep their `this` binding.
    switch (level) {
      case 'debug':
        pinoLogger.debug(obj, scrubbedMessage);
        break;
      case 'info':
        pinoLogger.info(obj, scrubbedMessage);
        break;
      case 'warn':
        pinoLogger.warn(obj, scrubbedMessage);
        break;
      case 'error':
        pinoLogger.error(obj, scrubbedMessage);
        break;
    }
  }

  debug(message: string, ...args: unknown[]) {
    this.log('debug', message, ...args);
  }

  info(message: string, ...args: unknown[]) {
    this.log('info', message, ...args);
  }

  warn(message: string, ...args: unknown[]) {
    this.log('warn', message, ...args);
  }

  error(message: string, ...args: unknown[]) {
    this.log('error', message, ...args);
  }
}

export const logger = new Logger();

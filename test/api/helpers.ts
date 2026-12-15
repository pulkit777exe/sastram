import { NextRequest } from 'next/server';
import { vi, type Mock } from 'vitest';
import { logger } from '@/lib/infrastructure/logger';
import { resetMockSession, setMockSession } from '../support/mock-auth-state';
import { resetMockHeaders, setMockHeaders } from '../support/mock-next-state';

export type MockRequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

export function mockRequest(url: string, options: MockRequestOptions = {}): NextRequest {
  const { method = 'GET', body, headers = {}, signal } = options;

  const allHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...headers,
  };

  if (body !== undefined && method !== 'GET') {
    return new NextRequest(new URL(url, 'http://localhost:3000'), {
      method,
      headers: allHeaders,
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  }

  return new NextRequest(new URL(url, 'http://localhost:3000'), {
    method,
    headers: allHeaders,
    ...(signal ? { signal } : {}),
  });
}

const defaultUser = {
  id: 'test-user-id',
  email: 'test@example.com',
  name: 'Test User',
  image: null,
  role: 'USER',
  status: 'ACTIVE',
};

export function createMockSession(user: Partial<typeof defaultUser> = {}): { user: typeof defaultUser } {
  return { user: { ...defaultUser, ...user } };
}

type RestorableMock = Mock & { restore: () => void };

function restorableMock(restore: () => void): RestorableMock {
  const mock = vi.fn() as unknown as RestorableMock;
  mock.restore = restore;
  return mock;
}

/**
 * Stubs authentication for tests.
 *
 * Vitest replacement for the old require.cache patching strategy: the
 * global `vi.mock` factories in test/vitest.setup.ts intercept
 * `@/modules/auth/session` and `@/modules/auth` and read the mutable
 * session written here (test/support/mock-auth-state.ts) on every call,
 * so calling stubAuth() takes effect for modules imported afterwards —
 * including route handlers imported at the top of the test file.
 *
 * Returns a one-element array holding a restorable pseudo-stub (instead of
 * the old sinon stub array) so existing `restoreStubs(...stubs)` cleanup
 * keeps working unchanged.
 */
export function stubAuth(session: { user: Record<string, unknown> } | null = createMockSession()): RestorableMock[] {
  setMockSession(session);
  return [restorableMock(() => resetMockSession())];
}

export function stubHeaders(): RestorableMock {
  setMockHeaders(new Headers());
  return restorableMock(() => resetMockHeaders());
}

export function stubLogger() {
  return {
    error: vi.spyOn(logger, 'error'),
    warn: vi.spyOn(logger, 'warn'),
    info: vi.spyOn(logger, 'info'),
    debug: vi.spyOn(logger, 'debug'),
  };
}

export function restoreStubs(...stubs: Array<RestorableMock | Mock | { restore?: () => void }>) {
  for (const stub of stubs) {
    try {
      const maybeRestore = (stub as { restore?: () => void }).restore;
      if (typeof maybeRestore === 'function') {
        maybeRestore.call(stub);
      } else if (typeof (stub as Mock).mockRestore === 'function') {
        (stub as Mock).mockRestore();
      }
    } catch {}
  }
}

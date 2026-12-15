// Vitest setup: registered after test/setup.ts (dotenv + NODE_ENV pin).
//
// Global module mocks that many tests rely on live here via `vi.mock`.
// Setup files run before each test file's own imports are evaluated, so
// these mocks apply to modules imported by the test file and by the
// source modules under test.
//
// Auth mock: `test/support/mock-auth-state.ts` holds the mutable session
// that `stubAuth()` (test/api/helpers.ts) writes; the factories below read
// it lazily on every call so a stubAuth() call takes effect immediately.

import { afterEach, vi } from 'vitest';

vi.mock('@/lib/services/queue', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services/queue')>('@/lib/services/queue');
  const state = (await import('./support/mock-queue-state')).enqueueJobState;
  return {
    ...actual,
    enqueueJob: (...args: unknown[]) =>
      state.stub
        ? state.stub(...args)
        : (actual.enqueueJob as (...a: unknown[]) => unknown)(...args),
  };
});

vi.mock('next/cache', async () => {
  const actual = await vi.importActual<typeof import('next/cache')>('next/cache');
  const state = (await import('./support/mock-cache-state')).revalidatePathState;
  return {
    ...actual,
    revalidatePath: (...args: unknown[]) => state.mock(...args),
  };
});

vi.mock('next/headers', async () => {
  const state = (await import('./support/mock-next-state')).headersState;
  const createMockCookieStore = (await import('./support/mock-next-state')).createMockCookieStore;
  const cookieStore = createMockCookieStore();
  return {
    headers: async () => state.headersList,
    cookies: async () => cookieStore,
  };
});

vi.mock('@/modules/auth/session', async () => {
  const state = (await import('./support/mock-auth-state')).authState;
  const actual = await vi.importActual<typeof import('@/modules/auth/session')>('@/modules/auth/session');

  // The real requireSession/requireSessionOrThrow perform DB ban checks and
  // redirects; the mock mirrors test/api/helpers.ts' previous require.cache
  // behaviour: null session -> AppError (throw variant) / redirect (session
  // variant), otherwise the payload built by stubAuth().
  async function requireSessionOrThrowMock(_checkBanStatus?: boolean) {
    if (!state.payload) {
      const { AppError } = await import('@/lib/utils/errors');
      throw new AppError('Unauthorized: no session', 'AUTH_REQUIRED', 401);
    }
    return state.payload;
  }

  async function requireSessionMock(_checkBanStatus?: boolean) {
    if (!state.payload) {
      const { redirect } = await import('next/navigation');
      redirect('/login');
    }
    return state.payload;
  }

  return {
    ...actual,
    getSession: async () => state.payload,
    requireSession: requireSessionMock,
    requireSessionOrThrow: requireSessionOrThrowMock,
  };
});

vi.mock('@/modules/auth', async () => {
  const state = (await import('./support/mock-auth-state')).authState;
  const actual = await vi.importActual<typeof import('@/modules/auth')>('@/modules/auth');

  async function requireSessionOrThrowMock(_checkBanStatus?: boolean) {
    if (!state.payload) {
      const { AppError } = await import('@/lib/utils/errors');
      throw new AppError('Unauthorized: no session', 'AUTH_REQUIRED', 401);
    }
    return state.payload;
  }

  async function requireSessionMock(_checkBanStatus?: boolean) {
    if (!state.payload) {
      const { redirect } = await import('next/navigation');
      redirect('/login');
    }
    return state.payload;
  }

  return {
    ...actual,
    getSession: async () => state.payload,
    requireSession: requireSessionMock,
    requireSessionOrThrow: requireSessionOrThrowMock,
  };
});

// React Testing Library cleanup between tests in jsdom-environment files.
// RTL only auto-registers cleanup when a global afterEach exists at import
// time; our suites import hooks explicitly, so register it here. Guarded by
// `document` presence so node-environment files are unaffected.
afterEach(async () => {
  if (typeof document !== 'undefined') {
    const { cleanup } = await import('@testing-library/react');
    cleanup();
  }
});

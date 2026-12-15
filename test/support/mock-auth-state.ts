/**
 * Mutable auth state shared between the global `vi.mock` factories in
 * test/vitest.setup.ts and the `stubAuth()` helper in test/api/helpers.ts.
 *
 * `payload` is the SessionPayload shape produced by stubAuth() from the
 * user-ish argument. `null` means "no session". Tests that never call
 * stubAuth() see `null`, which matches the unauthenticated default the old
 * require.cache stub produced only after stubAuth ran — tests that rely on
 * a real (unmocked) session must not import source modules that read
 * getSession/requireSession... in practice every test file that exercises
 * auth-gated code calls stubAuth() or installs its own per-file mock.
 */
export type MockSessionUser = {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  role: 'USER' | 'MODERATOR' | 'ADMIN';
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED';
};

export type MockSessionPayload = { user: MockSessionUser };

// Stored on globalThis so the state survives `vi.resetModules()` (a fresh
// module evaluation reuses the same object instead of forking the session).
const globalState = globalThis as unknown as {
  __sastramMockAuthState?: { payload: MockSessionPayload | null };
};
globalState.__sastramMockAuthState ??= { payload: null };
export const authState: { payload: MockSessionPayload | null } = globalState.__sastramMockAuthState;

const MOCK_ROLES = ['USER', 'MODERATOR', 'ADMIN'] as const;

function validMockRole(value: unknown): MockSessionUser['role'] {
  return (MOCK_ROLES as readonly string[]).includes(value as string)
    ? (value as MockSessionUser['role'])
    : 'USER';
}

export function setMockSession(session: { user: Record<string, unknown> } | null): void {
  if (session === null) {
    authState.payload = null;
    return;
  }
  authState.payload = {
    user: {
      id: session.user.id as string,
      email: session.user.email as string,
      name: (session.user.name as string) ?? null,
      image: (session.user.image as string) ?? null,
      role: validMockRole(session.user.role),
      status: ((session.user.status as string) ?? 'ACTIVE') as MockSessionUser['status'],
    },
  };
}

export function resetMockSession(): void {
  authState.payload = null;
}

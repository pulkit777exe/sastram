import { vi, type Mock } from 'vitest';

export type EnqueueJobResult =
  | { status: string; ok: boolean }
  | ((...args: never[]) => { status: string; ok: boolean } | Promise<{ status: string; ok: boolean }>);

/**
 * Shared state for the global `@/lib/services/queue` mock in
 * test/vitest.setup.ts. When `stub` is null the mock delegates to the real
 * enqueueJob; `stubEnqueueJob()` installs a vi.fn that tests assert on.
 * Stored on globalThis to survive vi.resetModules().
 */
const globalQueue = globalThis as unknown as {
  __sastramMockQueueState?: { stub: Mock | null };
};
globalQueue.__sastramMockQueueState ??= { stub: null };
export const enqueueJobState: { stub: Mock | null } = globalQueue.__sastramMockQueueState;

export function stubEnqueueJob(
  result: EnqueueJobResult = { status: 'published', ok: true },
): Mock {
  const stub =
    typeof result === 'function'
      ? vi.fn().mockImplementation(result as (...args: unknown[]) => unknown)
      : vi.fn().mockResolvedValue(result);
  enqueueJobState.stub = stub;
  return stub;
}

export function resetEnqueueJobStub(): void {
  enqueueJobState.stub = null;
}

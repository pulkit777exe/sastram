import { vi, type Mock } from 'vitest';

/**
 * Shared state for the global `next/cache` mock in test/vitest.setup.ts.
 * Only `revalidatePath` is overridden (the real one throws outside a
 * request scope); everything else spreads the actual module.
 *
 * Tests that previously did
 *   `vi.spyOn(require('next/cache'), 'revalidatePath')` (sinon originally)
 * now assign `revalidateStub = stubRevalidatePath()` and can assert on the
 * returned mock exactly like the old stub.
 */
const globalCache = globalThis as unknown as {
  __sastramMockCacheState?: { mock: Mock };
};
globalCache.__sastramMockCacheState ??= { mock: vi.fn(async () => undefined) };
export const revalidatePathState: { mock: Mock } = globalCache.__sastramMockCacheState;

export function stubRevalidatePath(): Mock {
  revalidatePathState.mock.mockReset();
  revalidatePathState.mock.mockResolvedValue(undefined);
  return revalidatePathState.mock;
}

export function resetRevalidatePath(): void {
  revalidatePathState.mock.mockClear();
}

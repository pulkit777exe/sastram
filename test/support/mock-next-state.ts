/**
 * Mutable state for the global `next/headers` mock registered in
 * test/vitest.setup.ts. `stubHeaders()` (test/api/helpers.ts) writes
 * `headersList`; the mock factory reads it on every `headers()` call.
 */
const globalHeaders = globalThis as unknown as {
  __sastramMockHeadersState?: { headersList: Headers };
};
globalHeaders.__sastramMockHeadersState ??= { headersList: new Headers() };
export const headersState: { headersList: Headers } = globalHeaders.__sastramMockHeadersState;

export function setMockHeaders(headers: Headers): void {
  headersState.headersList = headers;
}

export function resetMockHeaders(): void {
  headersState.headersList = new Headers();
}

/** Minimal cookie store stand-in (get/getAll/set/delete/has/toString). */
export function createMockCookieStore() {
  const jar = new Map<string, { name: string; value: string }>();
  return {
    get(name: string) {
      const entry = jar.get(name);
      return entry ? { name: entry.name, value: entry.value } : undefined;
    },
    getAll() {
      return [...jar.values()];
    },
    set(name: string, value: string) {
      jar.set(name, { name, value });
    },
    delete(name: string) {
      jar.delete(name);
    },
    has(name: string) {
      return jar.has(name);
    },
    toString() {
      return [...jar.values()].map((c) => `${c.name}=${c.value}`).join('; ');
    },
  };
}

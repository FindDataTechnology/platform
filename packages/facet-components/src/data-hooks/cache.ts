/**
 * The cache behind `useResource`.
 *
 * Three behaviours dominate every list page and are therefore the three things
 * this module exists to guarantee:
 *
 * 1. **Dedupe** — two components mounting with the same `queryKey` must produce
 *    one request, not two. The in-flight promise is stored per key.
 * 2. **Stale-while-revalidate** — a cached list paints instantly; if it is older
 *    than `staleTime` a refresh runs in the background without a loading state.
 * 3. **Retry with backoff** — failing fetches retry 1s/2s/4s, then surface the
 *    error. `refetch()` resets the count.
 *
 * Everything external (clock, sleep, fetch) is injectable so the tests below can
 * assert the schedule without waiting a second.
 */

export type EntryStatus = "idle" | "loading" | "success" | "error";

export interface ResourceSnapshot<T> {
  data: T | undefined;
  error: unknown;
  status: EntryStatus;
  /** Epoch ms of the last successful load; 0 when never loaded. */
  updatedAt: number;
  /** True while any request for this key is in flight. */
  fetching: boolean;
}

export interface CacheDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Default freshness window: 30s, per the spec. */
  staleTime?: number;
  /** Default retry schedule: 1s, 2s, 4s. */
  retryDelays?: readonly number[];
}

export type LoadMode = "mount" | "force" | "background";

const EMPTY: ResourceSnapshot<unknown> = {
  data: undefined,
  error: null,
  status: "idle",
  updatedAt: 0,
  fetching: false,
};

export function stableKey(queryKey: readonly unknown[] | string): string {
  return typeof queryKey === "string" ? queryKey : JSON.stringify(queryKey);
}

/* ────────────────────── optimistic list transformations ────────────────── */

/** Insert at the head of a list, or return a one-item list. */
export function listInsert<T>(data: T[] | undefined, item: T): T[] {
  return [item, ...(data ?? [])];
}

/** Replace one row by id, preserving order; unknown ids are a no-op. */
export function listPatch<T>(
  data: T[] | undefined,
  id: string,
  patch: Partial<T>,
  idOf: (row: T) => string
): T[] {
  return (data ?? []).map((row) => (idOf(row) === id ? { ...row, ...patch } : row));
}

/** Drop one row by id. */
export function listRemove<T>(data: T[] | undefined, id: string, idOf: (row: T) => string): T[] {
  return (data ?? []).filter((row) => idOf(row) !== id);
}

/* ───────────────────────────────── cache ───────────────────────────────── */

export interface ResourceCache {
  get<T>(key: string): ResourceSnapshot<T>;
  subscribe(key: string, listener: () => void): () => void;
  /** Mount semantics: cache hit is instant; stale hits revalidate in background. */
  load<T>(key: string, fetcher: () => Promise<T>): Promise<T>;
  /** Always go to the network; resolves with fresh data, rejects on failure. */
  refetch<T>(key: string, fetcher: () => Promise<T>): Promise<T>;
  setData<T>(key: string, data: T): void;
  patchData<T>(key: string, updater: (current: T | undefined) => T): void;
  fail(key: string, error: unknown): void;
  reset(key: string): void;
  clear(): void;
  size(): number;
}

export function createResourceCache(deps: CacheDeps = {}): ResourceCache {
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const staleTime = deps.staleTime ?? 30_000;
  const retryDelays = deps.retryDelays ?? [1_000, 2_000, 4_000];

  const entries = new Map<string, ResourceSnapshot<unknown>>();
  const listeners = new Map<string, Set<() => void>>();
  const inflight = new Map<string, Promise<unknown>>();

  const notify = (key: string) => {
    const set = listeners.get(key);
    if (!set) return;
    for (const listener of [...set]) listener();
  };

  const write = (key: string, next: ResourceSnapshot<unknown>) => {
    entries.set(key, next);
    notify(key);
  };

  const read = (key: string): ResourceSnapshot<unknown> => entries.get(key) ?? EMPTY;

  async function fetchWithRetry<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
    let attempt = 0;
    for (;;) {
      try {
        return await fetcher();
      } catch (error) {
        const delay = retryDelays[attempt];
        if (delay === undefined) throw error;
        attempt += 1;
        // A retry keeps the key "fetching" — the spec wants loading true during
        // retries and only flips to error after the last failure.
        write(key, { ...read(key), fetching: true });
        await sleep(delay);
      }
    }
  }

  function run<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
    const existing = inflight.get(key) as Promise<T> | undefined;
    if (existing) return existing;
    const promise = fetchWithRetry(key, fetcher)
      .then((data) => {
        write(key, { data, error: null, status: "success", updatedAt: now(), fetching: false });
        return data;
      })
      .catch((error: unknown) => {
        write(key, { ...read(key), error, status: "error", fetching: false });
        throw error;
      })
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, promise);
    return promise;
  }

  return {
    get<T>(key: string): ResourceSnapshot<T> {
      return read(key) as ResourceSnapshot<T>;
    },

    subscribe(key, listener) {
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(key);
      };
    },

    load<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
      const entry = read(key) as ResourceSnapshot<T>;
      if (entry.data !== undefined) {
        const age = now() - entry.updatedAt;
        if (age > staleTime && !inflight.has(key)) {
          // Background revalidation: errors are swallowed here and only surface
          // through `error`, never by replacing the data the user is reading.
          void run(key, fetcher).catch(() => undefined);
        }
        return Promise.resolve(entry.data);
      }
      write(key, { ...entry, status: "loading", fetching: true });
      return run(key, fetcher);
    },

    refetch<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
      const entry = read(key) as ResourceSnapshot<T>;
      write(key, {
        ...entry,
        status: entry.data === undefined ? "loading" : entry.status,
        fetching: true,
        error: null,
      });
      return run(key, fetcher);
    },

    setData<T>(key: string, data: T) {
      write(key, { data, error: null, status: "success", updatedAt: now(), fetching: false });
    },

    patchData<T>(key: string, updater: (current: T | undefined) => T) {
      const entry = read(key) as ResourceSnapshot<T>;
      write(key, { ...entry, data: updater(entry.data), status: "success" });
    },

    fail(key, error) {
      write(key, { ...read(key), error, status: "error", fetching: false });
    },

    reset(key) {
      inflight.delete(key);
      write(key, { ...EMPTY });
    },

    clear() {
      entries.clear();
      inflight.clear();
      for (const key of [...listeners.keys()]) notify(key);
    },

    size() {
      return entries.size;
    },
  };
}

/** Process-wide cache: hooks share it, so two pages dedupe as well. */
export const defaultCache: ResourceCache = createResourceCache();

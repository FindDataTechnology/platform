/**
 * Three zero-dependency data hooks.
 *
 * `useResource` owns fetching, caching, retry and optimistic mutations.
 * `useServerTable` adds the four parameters every server table needs and keeps
 * them in the URL. `useFilterSync` owns filters-in-the-URL. They share one cache
 * and one codec (`./cache`, `./query`), so a filter change and a page change
 * cannot invent two different wire formats.
 *
 * No TanStack Query, no SWR, no axios: React built-ins and `fetch`. Hosts that
 * already run TanStack Query can use
 * `@finddatatechnology/facet-components/adapters/tanstack-query` for the same
 * signatures.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  defaultCache,
  listPatch,
  listRemove,
  stableKey,
  type ResourceCache,
  type ResourceSnapshot,
} from "./cache";
import {
  browserHistory,
  changedKeys,
  createFilterSync,
  type FilterSpec,
  type FilterValues,
} from "./filter-sync";
import { itemUrl, normalizeTablePayload, requestJson, type TablePayload } from "./http";
import {
  TABLE_PARAM_NAMES,
  appendTableParams,
  encodeFilter,
  mergeSearch,
  parseTableParams,
  toSearch,
  type SortDirection,
} from "./query";

export type { FilterKind, SortDirection, TableParams } from "./query";
export type { FilterSpec, FilterValues } from "./filter-sync";
export type { TablePayload } from "./http";
export { HttpError, normalizeTablePayload } from "./http";
export { createResourceCache, createResourceCache as createCache } from "./cache";

const EMPTY_SPECS: readonly FilterSpec[] = [];

function useSnapshot<T>(cache: ResourceCache, key: string): ResourceSnapshot<T> {
  const subscribe = useCallback((listener: () => void) => cache.subscribe(key, listener), [cache, key]);
  const get = useCallback(() => cache.get<T>(key), [cache, key]);
  return useSyncExternalStore(subscribe, get, get);
}

function defaultIdOf(row: unknown): string {
  if (row && typeof row === "object" && "id" in row) return String((row as { id: unknown }).id);
  return "";
}

/* ──────────────────────────────── useResource ──────────────────────────── */

export interface UseResourceOptions<TData, TCreate = Partial<TData>, TUpdate = Partial<TData>> {
  /** Collection URL, e.g. `/api/keys`. */
  endpoint: string;
  /** Cache identity. Same key ⇒ same request, across components and pages. */
  queryKey: readonly unknown[] | string;
  /** Custom transport; when omitted, `requestJson(endpoint)` is used. */
  fetcher?: () => Promise<TData>;
  initialData?: TData;
  enabled?: boolean;
  optimistic?: boolean;
  cache?: ResourceCache;
  headers?: Record<string, string>;
  idOf?: (row: TData) => string;
  itemPath?: (id: string) => string;
  /** Transport overrides — useful for non-REST endpoints. */
  onCreate?: (values: TCreate) => Promise<TData>;
  onUpdate?: (id: string, patch: TUpdate) => Promise<TData>;
  onRemove?: (id: string) => Promise<void>;
}

export interface UseResourceResult<TData, TCreate, TUpdate> {
  data: TData | undefined;
  loading: boolean;
  fetching: boolean;
  error: unknown;
  refetch: () => Promise<TData | undefined>;
  mutate: (updater: (current: TData | undefined) => TData) => void;
  create: (values: TCreate) => Promise<TData | undefined>;
  update: (id: string, patch: TUpdate) => Promise<TData | undefined>;
  remove: (id: string) => Promise<void>;
  invalidate: () => void;
}

export function useResource<TData, TCreate = Partial<TData>, TUpdate = Partial<TData>>(
  options: UseResourceOptions<TData, TCreate, TUpdate>
): UseResourceResult<TData, TCreate, TUpdate> {
  const {
    endpoint,
    queryKey,
    fetcher,
    initialData,
    enabled = true,
    optimistic = false,
    headers,
    idOf = defaultIdOf as (row: TData) => string,
    itemPath = (id: string) => itemUrl(endpoint, id),
    onCreate,
    onUpdate,
    onRemove,
  } = options;

  const cache = options.cache ?? defaultCache;
  const key = stableKey(queryKey);
  const snapshot = useSnapshot<TData>(cache, key);

  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const headersRef = useRef(headers);
  headersRef.current = headers;

  const load = useCallback(() => {
    const transport =
      fetchRef.current ?? (() => requestJson(endpoint, { headers: headersRef.current }) as Promise<TData>);
    return transport();
  }, [endpoint]);

  useEffect(() => {
    if (!enabled) return;
    if (initialData !== undefined && cache.get<TData>(key).data === undefined) {
      cache.setData(key, initialData);
    }
    void cache.load(key, load).catch(() => undefined);
  }, [cache, enabled, key, load, initialData]);

  /** Refresh in the background: the list already shows something true enough. */
  const revalidate = useCallback(() => {
    void cache.refetch(key, load).catch(() => undefined);
  }, [cache, key, load]);

  const refetch = useCallback(async () => {
    try {
      return await cache.refetch(key, load);
    } catch {
      return cache.get<TData>(key).data;
    }
  }, [cache, key, load]);

  const mutate = useCallback(
    (updater: (current: TData | undefined) => TData) => cache.patchData(key, updater),
    [cache, key]
  );

  const create = useCallback(
    async (values: TCreate) => {
      const previous = cache.get<TData>(key).data;
      const tempId = `optimistic-${Date.now()}`;
      if (optimistic && Array.isArray(previous)) {
        const placeholder = { ...(values as object), id: tempId } as unknown as TData;
        cache.setData(key, [placeholder, ...(previous as TData[])] as unknown as TData);
      }
      try {
        const created = onCreate
          ? await onCreate(values)
          : ((await requestJson(endpoint, { method: "POST", body: values, headers })) as TData);
        if (optimistic && Array.isArray(previous)) {
          cache.setData(
            key,
            (previous as TData[]).map((row) => (idOf(row) === tempId ? created : row)) as unknown as TData
          );
        }
        revalidate();
        return created;
      } catch (error) {
        if (optimistic && previous !== undefined) cache.setData(key, previous);
        cache.fail(key, error);
        throw error;
      }
    },
    [cache, key, endpoint, headers, idOf, onCreate, optimistic, revalidate]
  );

  const update = useCallback(
    async (id: string, patch: TUpdate) => {
      const previous = cache.get<TData>(key).data;
      if (optimistic && previous !== undefined) {
        if (Array.isArray(previous)) {
          cache.setData(
            key,
            listPatch(previous as TData[], id, patch as Partial<TData>, idOf) as unknown as TData
          );
        } else if (previous && typeof previous === "object") {
          cache.setData(key, { ...(previous as object), ...(patch as object) } as TData);
        }
      }
      try {
        const updated = onUpdate
          ? await onUpdate(id, patch)
          : ((await requestJson(itemPath(id), { method: "PATCH", body: patch, headers })) as TData);
        if (optimistic && previous !== undefined && Array.isArray(previous) && updated && typeof updated === "object") {
          cache.setData(
            key,
            listPatch(previous as TData[], id, updated as Partial<TData>, idOf) as unknown as TData
          );
        } else if (!optimistic) {
          revalidate();
        }
        return updated;
      } catch (error) {
        if (previous !== undefined) cache.setData(key, previous);
        cache.fail(key, error);
        throw error;
      }
    },
    [cache, key, idOf, itemPath, headers, onUpdate, optimistic, revalidate]
  );

  const remove = useCallback(
    async (id: string) => {
      const previous = cache.get<TData>(key).data;
      if (Array.isArray(previous)) {
        cache.setData(key, listRemove(previous as TData[], id, idOf) as unknown as TData);
      }
      try {
        if (onRemove) await onRemove(id);
        else await requestJson(itemPath(id), { method: "DELETE", headers });
        if (!Array.isArray(previous)) revalidate();
      } catch (error) {
        if (previous !== undefined) cache.setData(key, previous);
        cache.fail(key, error);
        throw error;
      }
    },
    [cache, key, idOf, itemPath, headers, onRemove, revalidate]
  );

  return {
    data: snapshot.data,
    loading: snapshot.status === "loading" && snapshot.data === undefined,
    fetching: snapshot.fetching,
    error: snapshot.error,
    refetch,
    mutate,
    create,
    update,
    remove,
    invalidate: () => cache.reset(key),
  };
}

/* ────────────────────────────── useServerTable ─────────────────────────── */

export interface UseServerTableOptions<TData> {
  endpoint: string;
  initialPage?: number;
  pageSize?: number;
  initialSort?: { key: string; direction: SortDirection } | null;
  /** Reflect page/pageSize/sort in the URL and adopt them on mount + popstate. */
  syncUrl?: boolean;
  debounceMs?: number;
  paramNames?: typeof TABLE_PARAM_NAMES;
  filterSpecs?: readonly FilterSpec[];
  extraParams?: Record<string, string | number | boolean | undefined>;
  normalize?: (raw: unknown) => TablePayload<TData>;
  headers?: Record<string, string>;
  cache?: ResourceCache;
  enabled?: boolean;
}

export interface UseServerTableResult<TData> {
  rows: TData[];
  total: number;
  loading: boolean;
  fetching: boolean;
  error: unknown;
  page: number;
  pageSize: number;
  sortKey: string | null;
  sortDirection: SortDirection | null;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  setSort: (key: string | null, direction?: SortDirection) => void;
  refetch: () => void;
  filters: FilterValues;
  setFilter: (key: string, value: unknown) => void;
  setFilters: (patch: FilterValues) => void;
  clearFilters: () => void;
}

/** Debounce a value; the first value is returned synchronously. */
export function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (delayMs <= 0) {
      setDebounced(value);
      return;
    }
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function useServerTable<TData>(
  options: UseServerTableOptions<TData>
): UseServerTableResult<TData> {
  const {
    endpoint,
    pageSize: initialPageSize = 20,
    initialPage = 1,
    initialSort = null,
    syncUrl = true,
    debounceMs = 250,
    paramNames = TABLE_PARAM_NAMES,
    filterSpecs = EMPTY_SPECS,
    extraParams,
    normalize,
    headers,
    cache,
    enabled = true,
  } = options;

  const history = useMemo(() => browserHistory(), []);
  const fromUrl = useMemo(
    () => (syncUrl && typeof window !== "undefined" ? parseTableParams(history.getSearch(), paramNames) : {}),
    [history, syncUrl, paramNames]
  );

  const [page, setPageState] = useState(fromUrl.page ?? initialPage);
  const [pageSize, setPageSizeState] = useState(fromUrl.pageSize ?? initialPageSize);
  const [sortKey, setSortKeyState] = useState<string | null>(fromUrl.sortKey ?? initialSort?.key ?? null);
  const [sortDirection, setSortDirectionState] = useState<SortDirection | null>(
    fromUrl.sortDirection ?? initialSort?.direction ?? null
  );

  const filterStore = useFilterStore(filterSpecs, { debounceMs: 0 });
  const filters = filterStore.filters;

  const query = useMemo(() => {
    let url = appendTableParams(endpoint, { page, pageSize, sortKey, sortDirection }, paramNames);
    const pairs: Array<[string, string]> = [];
    for (const spec of filterSpecs) {
      for (const pair of encodeFilter(spec.key, spec.kind, filters[spec.key])) {
        if (pair[1] !== "") pairs.push(pair);
      }
    }
    if (extraParams) {
      for (const [key, value] of Object.entries(extraParams)) {
        if (value !== undefined) pairs.push([key, String(value)]);
      }
    }
    const search = toSearch(pairs);
    if (search) url += `${url.includes("?") ? "&" : "?"}${search}`;
    return url;
  }, [endpoint, page, pageSize, sortKey, sortDirection, paramNames, filterSpecs, filters, extraParams]);

  const fetchUrl = useDebounced(query, debounceMs);

  const fetcher = useCallback(async () => {
    const raw = await requestJson(fetchUrl, { headers });
    return normalize ? normalize(raw) : normalizeTablePayload<TData>(raw);
  }, [fetchUrl, headers, normalize]);

  const resource = useResource<TablePayload<TData>>({
    endpoint: fetchUrl,
    queryKey: [fetchUrl],
    fetcher,
    cache,
    enabled,
  });

  useEffect(() => {
    if (!syncUrl || typeof window === "undefined") return;
    const pairs: Array<[string, string]> = [
      ["page", String(page)],
      ["pageSize", String(pageSize)],
    ];
    if (sortKey) pairs.push(["sort", sortKey]);
    if (sortKey && sortDirection) pairs.push(["dir", sortDirection]);
    const search = mergeSearch(window.location.search, ["page", "pageSize", "sort", "dir"], pairs);
    if (search !== window.location.search) history.replace(search);
  }, [page, pageSize, sortKey, sortDirection, syncUrl, history]);

  useEffect(() => {
    if (!syncUrl || typeof window === "undefined") return;
    const onPop = () => {
      const next = parseTableParams(window.location.search, paramNames);
      setPageState(next.page ?? initialPage);
      setPageSizeState(next.pageSize ?? initialPageSize);
      setSortKeyState(next.sortKey ?? null);
      setSortDirectionState(next.sortDirection ?? null);
      filterStore.sync();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [syncUrl, paramNames, initialPage, initialPageSize, filterStore]);

  const setSort = useCallback(
    (key: string | null, direction?: SortDirection) => {
      if (key === null) {
        setSortKeyState(null);
        setSortDirectionState(null);
        return;
      }
      const nextDirection =
        direction ?? (sortKey === key ? (sortDirection === "asc" ? "desc" : "asc") : "asc");
      setSortKeyState(key);
      setSortDirectionState(nextDirection);
    },
    [sortKey, sortDirection]
  );

  const payload = resource.data;

  return {
    rows: payload?.rows ?? [],
    total: payload?.total ?? 0,
    loading: resource.loading,
    fetching: resource.fetching,
    error: resource.error,
    page,
    pageSize,
    sortKey,
    sortDirection,
    setPage: setPageState,
    setPageSize: (size: number) => {
      setPageSizeState(size);
      setPageState(1);
    },
    setSort,
    refetch: () => {
      void resource.refetch();
    },
    filters,
    setFilter: filterStore.setFilter,
    setFilters: filterStore.setFilters,
    clearFilters: filterStore.clearFilters,
  };
}

/* ────────────────────────────── useFilterSync ──────────────────────────── */

export interface UseFilterSyncOptions {
  syncMode?: "push" | "replace";
  debounceMs?: number;
}

export interface UseFilterSyncResult {
  filters: FilterValues;
  setFilter: (key: string, value: unknown) => void;
  setFilters: (patch: FilterValues) => void;
  clearFilters: () => void;
  resetFilters: () => void;
  activeCount: number;
  activeKeys: string[];
}

function useFilterStore(specs: readonly FilterSpec[], options: UseFilterSyncOptions) {
  const specsKey = JSON.stringify(specs.map((spec) => [spec.key, spec.kind, spec.defaultValue ?? null]));
  const handleRef = useRef<{ key: string; store: ReturnType<typeof createFilterSync> } | null>(null);
  if (!handleRef.current || handleRef.current.key !== specsKey) {
    handleRef.current = { key: specsKey, store: createFilterSync(specs, browserHistory(), options) };
  }
  const store = handleRef.current.store;
  const filters = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.get(),
    () => store.get()
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPop = () => store.syncFromUrl();
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      store.flush();
    };
  }, [store]);

  return {
    filters,
    setFilter: store.setFilter,
    setFilters: store.setFilters,
    clearFilters: store.clearFilters,
    resetFilters: store.resetFilters,
    activeCount: changedKeys(specs, filters).length,
    activeKeys: changedKeys(specs, filters),
    /** Adopt the URL after a `popstate` the table itself handled. */
    sync: store.syncFromUrl,
  };
}

export function useFilterSync(
  specs: readonly FilterSpec[],
  options: UseFilterSyncOptions = {}
): UseFilterSyncResult {
  const store = useFilterStore(specs, options);
  return {
    filters: store.filters,
    setFilter: store.setFilter,
    setFilters: store.setFilters,
    clearFilters: store.clearFilters,
    resetFilters: store.resetFilters,
    activeCount: store.activeCount,
    activeKeys: store.activeKeys,
  };
}

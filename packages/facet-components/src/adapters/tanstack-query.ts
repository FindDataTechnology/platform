/**
 * Optional TanStack Query adapter.
 *
 * The package cannot import TanStack (zero-dependency contract), so this module
 * accepts the pieces it needs. Two layers:
 *
 * - `resourceQueryOptions` / `tableQueryOptions` — plain option objects any
 *   `useQuery` call can spread. No binding, no assumption about the version.
 * - `createTanStackAdapter({useQuery, useQueryClient})` — hooks with the *same
 *   signatures and result shape* as `useResource`, so a service on TanStack can
 *   migrate page by page instead of rewriting its data layer.
 */

import { useCallback } from "react";
import type { UseResourceOptions, UseResourceResult } from "../data-hooks/index";
import { normalizeTablePayload, requestJson, type TablePayload } from "../data-hooks/http";
import type { ResourceCache } from "../data-hooks/cache";
import { defaultCache } from "../data-hooks/cache";
import { itemUrl } from "../data-hooks/http";

export interface QueryOptionsLike<TData> {
  queryKey: readonly unknown[];
  queryFn: () => Promise<TData>;
  staleTime?: number;
  enabled?: boolean;
}

export function resourceQueryOptions<TData>(
  options: Pick<UseResourceOptions<TData>, "endpoint" | "queryKey" | "fetcher" | "headers" | "enabled"> & {
    staleTime?: number;
  }
): QueryOptionsLike<TData> {
  const queryFn =
    options.fetcher ??
    (() => requestJson(options.endpoint, { headers: options.headers }) as Promise<TData>);
  return {
    queryKey: Array.isArray(options.queryKey) ? options.queryKey : [options.queryKey],
    queryFn,
    staleTime: options.staleTime,
    enabled: options.enabled,
  };
}

/** Key for a server table — stable, ordered, and safe to pass to `invalidateQueries`. */
export function tableQueryKey(base: readonly unknown[], params: Record<string, unknown>): unknown[] {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value !== undefined && value !== null && value !== "") sorted[key] = value;
  }
  return [...base, sorted];
}

export function tableQueryOptions<TData>(options: {
  queryKey: readonly unknown[];
  url: string;
  headers?: Record<string, string>;
  normalize?: (raw: unknown) => TablePayload<TData>;
  staleTime?: number;
}): QueryOptionsLike<TablePayload<TData>> {
  return {
    queryKey: options.queryKey,
    staleTime: options.staleTime,
    queryFn: async () => {
      const raw = await requestJson(options.url, { headers: options.headers });
      return options.normalize ? options.normalize(raw) : normalizeTablePayload<TData>(raw);
    },
  };
}

/* ─────────────────────────────── bindings ──────────────────────────────── */

export interface QueryLike<TData> {
  data?: TData;
  isLoading?: boolean;
  isFetching?: boolean;
  isPending?: boolean;
  error?: unknown;
  refetch?: () => Promise<unknown>;
}

export interface TanStackBindings {
  useQuery: <TData>(options: QueryOptionsLike<TData>) => QueryLike<TData>;
  useQueryClient?: () => { invalidateQueries?: (filters: { queryKey: readonly unknown[] }) => unknown };
  /** Optional shared cache for optimistic writes before the refetch lands. */
  cache?: ResourceCache;
}

export interface TanStackAdapter {
  useResource: <TData, TCreate = Partial<TData>, TUpdate = Partial<TData>>(
    options: UseResourceOptions<TData, TCreate, TUpdate>
  ) => UseResourceResult<TData, TCreate, TUpdate>;
}

export function createTanStackAdapter(bindings: TanStackBindings): TanStackAdapter {
  const cache = bindings.cache ?? defaultCache;
  return {
    useResource: (options) => useResource(bindings, cache, options),
  };
}

/** Same API as `useResource`, backed by the host's TanStack client. */
function useResource<TData, TCreate = Partial<TData>, TUpdate = Partial<TData>>(
  bindings: TanStackBindings,
  cache: ResourceCache,
  options: UseResourceOptions<TData, TCreate, TUpdate>
): UseResourceResult<TData, TCreate, TUpdate> {
  const client = bindings.useQueryClient?.();
  const query = bindings.useQuery<TData>(resourceQueryOptions<TData>(options));
  const key = String(JSON.stringify(options.queryKey));
  const idOf =
    options.idOf ?? ((row: TData) => String((row as { id?: unknown }).id ?? ""));
  const itemPath = options.itemPath ?? ((id: string) => itemUrl(options.endpoint, id));

  const invalidate = useCallback(() => {
    void client?.invalidateQueries?.({ queryKey: queryOptionsKey(options) });
  }, [client, options]);

  return {
    data: query.data,
    loading: Boolean(query.isLoading ?? query.isPending),
    fetching: Boolean(query.isFetching ?? query.isLoading),
    error: query.error ?? null,
    refetch: async () => {
      await query.refetch?.();
      return query.data;
    },
    mutate: (updater) => cache.patchData(key, updater),
    create: async (values) => {
      const created = options.onCreate
        ? await options.onCreate(values)
        : ((await requestJson(options.endpoint, { method: "POST", body: values, headers: options.headers })) as TData);
      invalidate();
      return created;
    },
    update: async (id, patch) => {
      const updated = options.onUpdate
        ? await options.onUpdate(id, patch)
        : ((await requestJson(itemPath(id), { method: "PATCH", body: patch, headers: options.headers })) as TData);
      if (Array.isArray(query.data)) {
        cache.setData(
          key,
          (query.data as unknown as TData[]).map((row) => (idOf(row) === id ? { ...row, ...(updated as object) } : row)) as unknown as TData
        );
      }
      invalidate();
      return updated;
    },
    remove: async (id) => {
      if (options.onRemove) await options.onRemove(id);
      else await requestJson(itemPath(id), { method: "DELETE", headers: options.headers });
      if (Array.isArray(query.data)) {
        cache.setData(
          key,
          (query.data as unknown as TData[]).filter((row) => idOf(row) !== id) as unknown as TData
        );
      }
      invalidate();
    },
    invalidate,
  };
}

function queryOptionsKey<TData, TCreate, TUpdate>(
  options: UseResourceOptions<TData, TCreate, TUpdate>
): unknown[] {
  return Array.isArray(options.queryKey) ? [...options.queryKey] : [options.queryKey];
}

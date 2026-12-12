# facet-components/data-hooks Specification

## Purpose
Provides three zero-dependency React hooks for data fetching and state synchronization, eliminating hand-written fetch/loading/error/retry/optimistic-update boilerplate in every page, without introducing external dependencies like TanStack Query.

## Requirements

### Requirement: useResource hook for basic CRUD
The `useResource` hook SHALL accept `endpoint` (base URL), `queryKey` (array for cache identity), and options; return `{data, loading, error, refetch, mutate, create, update, remove}`; handle GET/POST/PATCH/DELETE automatically; support `optimistic: true` for immediate local updates with rollback on error.

#### Scenario: useResource fetches and caches list
- **WHEN** `useResource({endpoint: "/api/keys", queryKey: ["keys"]})` mounts
- **THEN** `loading=true` → fetch → `data` populated; second mount with same queryKey returns cached data instantly

#### Scenario: Optimistic update rolls back on error
- **WHEN** `optimistic=true`, `update(id, {name: "new"})` called, server rejects with 409
- **THEN** local data immediately shows "new"; on 409, data reverts to old value; `error` set; toast shows error

### Requirement: useServerTable hook for paginated/sorted tables
The `useServerTable` hook SHALL extend `useResource` with `page`, `pageSize`, `sortKey`, `sortDirection`; return `{data, loading, error, total, page, pageSize, sortKey, sortDirection, setPage, setPageSize, setSort, refetch}`; automatically append pagination/sort params to fetch URL (`?page=2&pageSize=20&sort=createdAt&dir=desc`); support `debounceMs` for sort/filter changes.

#### Scenario: Server table fetches with pagination params
- **WHEN** `useServerTable({endpoint: "/api/keys"})` with `page=2, pageSize=20, sortKey="createdAt", sortDirection="desc"`
- **THEN** fetch URL is `/api/keys?page=2&pageSize=20&sort=createdAt&dir=desc`

### Requirement: useFilterSync hook for URL-bound filters
The `useFilterSync` hook SHALL accept `filterSchema` (from FilterBar), `syncMode: "push" | "replace"`, `debounceMs`; return `{filters, setFilter, setFilters, clearFilters, resetFilters}`; read initial filters from `window.location.search`; on filter change, update URL query string; on URL change (back button), sync filters; support `parse`/`serialize` for complex types (date ranges, arrays).

#### Scenario: Filter sync updates URL on change
- **WHEN** `setFilter("status", "active")` called
- **THEN** URL becomes `?status=active` (pushState); browser back restores previous filter

#### Scenario: Date range serializes to ISO strings
- **WHEN** filter `dateRange: {start: Date, end: Date}` changes
- **THEN** URL gets `dateRange.start=2026-12-01T00:00:00.000Z&dateRange.end=2026-12-31T23:59:59.999Z`

### Requirement: Cache deduplication and stale-while-revalidate
All hooks SHALL share a single in-memory cache keyed by `queryKey`; concurrent mounts with same key deduplicate fetch; background refetch on `staleTime` expiry (default 30s) without showing loading; manual `refetch()` forces fresh fetch.

#### Scenario: Concurrent mounts deduplicate fetch
- **WHEN** two components call `useResource({queryKey: ["keys"]})` simultaneously
- **THEN** only one fetch fires; both receive same data promise

### Requirement: Retry with exponential backoff
Failed fetches SHALL auto-retry up to 3 times with exponential backoff (1s, 2s, 4s); after max retries, set `error` and stop; `refetch()` resets retry count.

#### Scenario: Failed fetch retries then errors
- **WHEN** fetch fails 3 times
- **THEN** `loading` true during retries; after 3rd failure, `error` set, `loading` false

### Requirement: Zero runtime dependencies
The hooks SHALL use only React built-ins (`useState`, `useEffect`, `useCallback`, `useRef`, `useSyncExternalStore`) and `fetch`; no external libraries; total gzipped size < 3KB.

#### Scenario: Bundle size stays small
- **WHEN** package is built
- **THEN** hooks entry point gzipped < 3KB

### Requirement: TypeScript types for all returns
The hooks SHALL export full TypeScript generics: `useResource<TData, TCreate, TUpdate>`, `useServerTable<TData>`, `useFilterSync<TSchema>`; infer types from Zod schemas when provided.

#### Scenario: TypeScript infers data shape from Zod
- **WHEN** `useResource({schema: KeySchema})` where `KeySchema = z.object({id: z.string(), name: z.string()})`
- **THEN** `data` typed as `Key[]`, `create` accepts `KeyCreate`, `update` accepts `Partial<Key>`

### Requirement: Agent-readable hook schemas
The package SHALL ship `data-hooks.schema.json` describing the hook options and return types in machine-readable form, so agents can generate correct hook usage from an endpoint definition.

#### Scenario: Schema validates hook configuration
- **WHEN** agent validates `{endpoint: "/api/keys", queryKey: ["keys"], optimistic: true}`
- **THEN** valid config passes; invalid queryKey shape or missing endpoint fails with specific error

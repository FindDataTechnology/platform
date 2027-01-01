---
id: data-hooks
version: 1.1.1
capabilities:
  can:
    - fetch a collection with 30s SWR, request dedupe and 1s/2s/4s retry backoff
    - keep page/pageSize/sort/filters in the URL and restore them on popstate
    - run optimistic create/update/delete with rollback on failure
    - adapt to TanStack Query without this package depending on it
  cannot:
    - manage websockets or server-sent events
    - cache across tabs (no localStorage cache)
    - replace a full state manager
  constraints:
    - queryKey must be stable; an inline array with changing order defeats dedupe
    - the URL is the source of truth when syncUrl is true
    - retries stop after three failures
---

# Data hooks

## Purpose

Three hooks that cover the data layer of every list page: `useResource` for a
collection and its CRUD, `useServerTable` for server pagination/sorting/filters,
`useFilterSync` for URL state alone. Zero runtime dependencies; the cache is
injected so it can be tested with a fake clock.

## When to use

- A page lists a resource and mutates it (create/edit/delete).
- Filters and paging should be shareable as a URL.
- You want one request when two components mount with the same key.

## When NOT to use

- A single one-off fetch that never refetches (call `requestJson` directly).
- Real-time streams.
- Global client state that is not server data.

## Minimal config example

```json
{ "kind": "useResource", "endpoint": "/api/keys", "queryKey": "keys" }
```

## Full config example

```json
{
  "kind": "useServerTable",
  "endpoint": "/api/audit",
  "queryKey": ["audit"],
  "pageSize": 50,
  "initialSort": { "key": "createdAt", "direction": "desc" },
  "syncUrl": true,
  "debounceMs": 250,
  "filters": [
    { "key": "status", "label": "状态", "type": "select" },
    { "key": "q", "label": "搜索", "type": "text" }
  ]
}
```

## Common patterns

1. **List page** — `useServerTable` returns `rows/total/page/sort/filters` plus setters; hand them to DataTable and FilterBar.
2. **Detail CRUD** — `useResource` returns `create/update/remove`; optimistic writes patch the list, failures roll back.
3. **URL only** — `useFilterSync(specs)` when data loading lives elsewhere.
4. **TanStack host** — `createTanStackAdapter({ useQuery, useQueryClient })` returns a `useResource` with the same result shape.
5. **Non-REST transport** — pass `fetcher`/`onCreate`/`onUpdate`; `requestJson` is only the default.

## Hard constraints

- `queryKey` is the cache identity; build it from primitives, not objects that change identity each render.
- With `syncUrl`, do not also own page/sort state in component state — the URL wins.
- Retry schedule is fixed (3 attempts); a 4xx is retried too, so make endpoints idempotent or supply `fetcher`.
- The adapter imports nothing from TanStack; you pass the bindings in.

## Accessibility

Hooks emit no DOM. What matters: expose `loading`/`fetching` separately so a
refresh does not blank the table, and surface `error` through `ErrorState` with a
retry that calls `refetch`.

## Theming

No variables — hooks are headless. Pair with DataTable/FilterBar for appearance.

# @finddatatechnology/facet-components

Paradigm components for work surfaces — the six shapes every admin product
rewrites: **DataTable**, **MasterDetail**, **FormDialog**, **FilterBar**,
**KPIRow + DashboardGrid**, and the **UI states** (empty / loading / error /
confirm / action menu / bulk bar). Three zero-dependency data hooks and an
agent-readable contract layer come with them.

- **One runtime dependency.** `@base-ui/react` provides the accessible interaction
  primitives; React and React DOM are peers. No TanStack, no icon package, no date library.
- **CSS-variable theming.** `styles.css` declares variables only — no component
  selectors — so a host themes by setting `--fc-*`, never by forking.
- **Agent contracts.** JSON Schemas, per-component guides and a capability index
  let an agent generate a correct config without guessing the API.

```bash
npm install @finddatatechnology/facet-components react react-dom
```

## Quick start

```tsx
import { DataTable, EmptyState, useServerTable } from "@finddatatechnology/facet-components";
import "@finddatatechnology/facet-components/styles.css";
```

```tsx
const table = useServerTable<Key>({
  endpoint: "/api/keys",
  queryKey: ["keys"],
  pageSize: 20,
  syncUrl: true,
});

<DataTable
  columns={[
    { key: "name", header: "名称", sortable: true },
    { key: "createdAt", header: "创建时间", mono: true },
  ]}
  data={table.rows}
  rowKey={(row) => row.id}
  loading={table.loading}
  error={table.error ? { message: String(table.error) } : null}
  emptyState={{ title: "还没有密钥" }}
  pagination={{
    page: table.page,
    pageSize: table.pageSize,
    total: table.total,
    onPageChange: (page, pageSize) => {
      table.setPage(page);
      table.setPageSize(pageSize);
    },
  }}
  sorting={{
    sortKey: table.sortKey,
    sortDirection: table.sortDirection,
    onSortChange: table.setSort,
  }}
/>;
```

Import a single component from its subpath to keep a bundle small:

```ts
import { DataTable } from "@finddatatechnology/facet-components/data-table";
import { useResource } from "@finddatatechnology/facet-components/data-hooks";
```

## Subpaths

| Import | Contents |
| --- | --- |
| `.` | everything |
| `./data-table` | DataTable + pagination/selection/virtualiser helpers |
| `./master-detail` | MasterDetail + URL/shortcut helpers |
| `./form-dialog` | FormDialog + validation/payload helpers |
| `./filter-bar` | FilterBar + filter/preset helpers |
| `./dashboard-grid` | KPIRow, DashboardGrid + layout/period/sparkline helpers |
| `./ui-states` | the six state primitives |
| `./data-hooks` | useResource, useServerTable, useFilterSync, cache + URL codec |
| `./adapters/tanstack-query` | opt-in TanStack bindings |
| `./styles.css` | the variable sheet |

## Compatibility

| Stack | Status | Notes |
| --- | --- | --- |
| React 18.2+ | ✅ | peer `react >=18`; hooks use only built-ins |
| React 19 | ✅ | the test suite runs on 19 |
| Vite 5 / 6 | ✅ | ESM output, no top-level await |
| Webpack 5 | ✅ | same ESM output; no Node built-ins in the browser graph |
| Next.js 14 / 15 | ✅ | wrap imports in a `"use client"` module; dialogs portal to `document.body` |
| Tailwind 3 / 4 | ✅ | no preflight or class dependency — variables only |
| Astro | ✅ (CSS only) | import `styles.css`; React components need the React integration |

Known limitations: components assume a browser DOM (render them client-side only),
portal-based dialogs need `document.body`, and IE11 is not supported.

## Theming

Set variables on `:root`, a `.fc-theme` wrapper, or any `[data-fc-theme]` node:

```css
:root {
  --fc-color-primary: #7c3aed;
  --fc-radius: 4px;
  --fc-font-sans: "Inter", system-ui, sans-serif;
  --fc-dashboard-gap: 20px;
}
```

See [THEMING.md](./THEMING.md) for the two layers and every variable.

## For agents

Start at [`schemas/capability-index.json`](./schemas/capability-index.json):
nine entries, each with `schemaPath` and `guidePath`. Load only what you need.
Guides live in [`docs/for-agents/`](./docs/for-agents) and carry a `capabilities`
block (`can` / `cannot` / `constraints`) for automated checks.

## Contracts the package enforces in CI

```bash
npm run typecheck            # strict, noUnused*, verbatimModuleSyntax
npm run test:logic           # node --test, no DOM
npm run test:dom             # vitest + jsdom
npm run build                # vite lib build + d.ts
npm run verify-zero-deps     # fails on any non-React import or dependency
npm run verify-schema-version # schema/guide/index version + examples + drift
npm run bundle-budget        # total gzip ≤ 48KB, each subpath ≤ 7KB (re-baselined from 15/5; see the script header)
```

## Status

v1.1.1. Six paradigms, three hooks, Base UI primitives and contract layer complete. Desktop/tablet
breakpoints only; mobile below 640px degrades to a single column (DataTable
scrolls horizontally by design). No built-in i18n — hosts pass copy.

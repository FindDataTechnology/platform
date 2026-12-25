---
id: data-table
version: 1.1.0
capabilities:
  can:
    - render a paginated or virtualised list from a declarative column list
    - sort, select rows and expose row/bulk actions with built-in confirmation
    - swap loading, empty and error surfaces without writing extra markup
  cannot:
    - accept inline render functions — configs name row fields only
    - nest a table inside a table cell
    - own column resizing or column pinning
  constraints:
    - rowKey must be unique and stable across refetches
    - virtualized requires a fixed rowHeight
    - selection is reported as ids, never as row objects
---

# DataTable

## Purpose

One table for every list surface: columns, pagination, sorting, selection, row
and bulk actions, and the four states a list can be in. It replaces the
hand-written `<table>` each page used to grow, and it is themed only through
`--fc-*` variables so no host forks it.

## When to use

- A resource collection (keys, models, services, audit rows) with more than ~10 rows.
- The page needs selection, bulk actions or a detail pane beside the list.
- Rows come from a data hook (`useResource`/`useServerTable`); the table only
  takes a `data` prop — it owns no data fetching.

## When NOT to use

- Fewer than five items that read better as a definition list.
- Content whose primary axis is visual (cards, galleries, charts).
- A tree or grouped hierarchy — this is a flat table.

## Minimal config example

```json
{
  "columns": [
    { "key": "name", "header": "名称" },
    { "key": "createdAt", "header": "创建时间", "mono": true }
  ]
}
```

## Full config example

The component owns no data fetching: `data` is the return value of a data hook
(`useResource`/`useServerTable`), never an endpoint key.

```json
{
  "rowKey": "id",
  "columns": [
    { "key": "name", "header": "名称", "sortable": true },
    { "key": "status", "header": "状态", "align": "center" },
    { "key": "createdAt", "header": "创建时间", "hideBelow": 768 }
  ],
  "pagination": { "page": 1, "pageSize": 20, "total": 128 },
  "sorting": { "sortKey": "createdAt", "sortDirection": "desc" },
  "rowActions": [
    { "label": "编辑" },
    { "label": "删除", "variant": "destructive", "confirm": true }
  ],
  "bulkActions": [{ "label": "导出" }],
  "emptyState": { "title": "还没有密钥", "description": "创建第一个密钥开始调用。" },
  "density": "cozy",
  "testId": "keys"
}
```

## Common patterns

1. **Server pagination** — drive `pagination.page/pageSize` from `useServerTable`; the table only reports intent.
2. **Row actions with confirmation** — `confirm: true` replaces a bespoke dialog; destructive entries render in red.
3. **Bulk workflow** — `bulkActions` items receive `{ ids, rows }`; the bar appears only when selection is non-empty.
4. **Audit log** — `virtualized: true`, `rowHeight: 36`, `density: "compact"`, no pagination.
5. **Filter + table** — pass `<FilterBar/>` through `filterBar`; both share the same URL state.

## Hard constraints

- `rowKey` must be stable; index-based keys break selection after sort.
- `virtualized` needs a fixed `rowHeight` (36 compact / 44 cozy); variable heights are unsupported.
- Action handlers are host code. A config carries labels and `confirm`, never functions.
- The table renders a real `<table role="grid">`; do not wrap it in another table.
- No endpoint keys exist (`dataEndpoint` etc.): fetching belongs to the data hooks, the component only consumes `data`.

## Accessibility

- Column headers are `<th scope="col">` with `aria-sort` when sortable.
- The select-all checkbox is indeterminate when only some page rows are selected.
- `ArrowUp`/`ArrowDown` move the active row, `Space` toggles selection, `Enter` opens the action menu.
- Loading and error surfaces are announced (`role="status"`, `role="alert"`).

## Theming

`--fc-table-border`, `--fc-table-header-bg`, `--fc-row-hover-bg`,
`--fc-selected-bg`, `--fc-sort-color`, `--fc-sort-active-color`,
`--fc-pagination-bg`, `--fc-pagination-border`, `--fc-pagination-active-bg`,
`--fc-cell-padding-x/y`, `--fc-row-height`.

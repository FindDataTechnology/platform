---
id: filter-bar
version: 1.1.0
capabilities:
  can:
    - render text/select/multi-select/date-range/number-range/boolean controls
    - show one removable pill per active filter and a single clear-all
    - sync values to the URL, with text input debounced and picks immediate
    - collapse advanced filters and remember that choice per host
  cannot:
    - own the data request — pair it with useServerTable/useFilterSync
    - invent option lists; options come from the config or host-supplied async options
    - translate labels — the host passes copy
  constraints:
    - filter keys are the URL param names; renaming a key breaks existing links
    - date ranges serialise as key.start/key.end ISO instants
    - a value equal to defaultValue is not written to the URL
---

# FilterBar

## Purpose

The filter chrome above a list: six control types, pills that show what is
active, and URL state that survives reload and back/forward. It is the only
place filter layout lives, so every page stops inventing its own chip row.

## When to use

- A list with two or more filters, at least one of them non-text.
- Filters must be shareable as a URL.
- The advanced half should stay out of the way until needed.

## When NOT to use

- A single search box (a plain input is smaller).
- Faceted search with counts computed server-side and reordered dynamically.
- Filters that change the page's data shape rather than narrowing a list.

## Minimal config example

```json
{
  "filters": [{ "key": "q", "label": "搜索", "type": "text" }]
}
```

## Full config example

```json
{
  "filters": [
    { "key": "q", "label": "搜索", "type": "text", "placeholder": "名称或 ID" },
    {
      "key": "status",
      "label": "状态",
      "type": "select",
      "defaultValue": "all",
      "options": [
        { "label": "全部", "value": "all" },
        { "label": "启用", "value": "active" },
        { "label": "停用", "value": "disabled" }
      ]
    },
    { "key": "created", "label": "创建时间", "type": "date-range" },
    { "key": "latency", "label": "P95 延迟", "type": "number-range", "advanced": true }
  ],
  "debounceMs": 250,
  "urlSync": true,
  "syncMode": "replace",
  "showPills": true,
  "showClear": true,
  "storageKey": "fc-filters:keys"
}
```

## Common patterns

1. **Table + filters** — one `useServerTable` reads the same keys; pass `<FilterBar/>` into `DataTable.filterBar`.
2. **Presets** — date filters accept presets (今天/最近 7 天/本月/上月); resolved against the local day, then stored as ISO.
3. **Async options** — the bar calls a host `asyncOptions(search)` function (never a config key); results are cached per search term for the session.
4. **Advanced section** — `advanced: true` hides behind a toggle whose open state persists in localStorage.
5. **Reset** — `clearFilters()` restores every default and writes the URL once.

## Hard constraints

- Keys are wire names; changing one breaks bookmarks and shared links.
- Text is debounced (default 300ms); selects and dates commit immediately.
- Empty and default values are omitted from the URL.
- Filter values are primitives, arrays or `{start,end}`/`{min,max}` — no nested objects.

## Accessibility

- Every control has a label; multi-select uses `aria-pressed` chips with `data-checked`.
- Pills expose "移除 <text>" as the remove button's accessible name.
- Advanced toggle is `aria-expanded`; the section is `role="group"` labelled by its trigger.

## Theming

`--fc-filter-gap`, `--fc-filter-input-bg`, `--fc-filter-input-border`,
`--fc-filter-pill-bg`, `--fc-filter-pill-hover`, `--fc-filter-pill-color`,
`--fc-filter-advanced-border`, `--fc-filter-preset-bg`.

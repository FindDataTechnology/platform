---
id: dashboard-grid
version: 1.1.0
capabilities:
  can:
    - lay out KPI cards and widgets on a responsive 1/2/3/4 column grid
    - wrap each widget in loading/empty/error surfaces automatically
    - persist drag order per host and refresh widgets on an interval
    - expose the selected period (今天/本周/本月/自定义) to every widget
  cannot:
    - draw charts — a widget is a host component
    - compute metrics or trends server-side
    - resize widgets by dragging edges (spans are declarative)
  constraints:
    - widget ids must be unique and stable; the saved order keys on them
    - a period selector changes one token, not per-widget ranges
    - refreshInterval is a floor, not a guarantee
---

# DashboardGrid + KPIRow

## Purpose

The dashboard shell: metrics at the top, widgets below, one period selector, and
a layout that survives reload. States and refresh are handled once here instead
of in every card.

## When to use

- An overview page with 2+ metrics and 2+ widgets.
- Users compare periods and expect that choice to persist in the URL.
- Widgets load independently and can fail independently.

## When NOT to use

- A single chart with no metrics (render the chart directly).
- A report that must print on one page with fixed positions.
- Widgets that depend on each other's hover/selection state.

## Minimal config example

```json
{
  "metrics": [{ "label": "密钥数", "value": 128 }]
}
```

## Full config example

```json
{
  "metrics": [
    { "key": "keys", "label": "密钥数", "value": 128, "trend": { "dir": "up", "pct": 12 }, "sparkline": [98, 104, 118, 128] },
    { "key": "errors", "label": "错误率", "value": "0.4%", "trend": { "dir": "down", "pct": 3 } }
  ],
  "widgets": [
    { "id": "traffic", "title": "调用量", "component": "TrafficChart", "colSpan": 2 },
    { "id": "errors", "title": "错误分布", "component": "ErrorPie", "rowSpan": 2 }
  ],
  "periodSelector": true,
  "periodSyncUrl": true,
  "reorderable": true,
  "storageKey": "fc-dashboard:overview"
}
```

## Common patterns

1. **Period-aware widgets** — the render prop receives `{ period, refresh, token }`; refetch on `token` change.
2. **Auto refresh** — `refreshInterval: 60000` bumps only that widget; the rest stay still.
3. **Independent failure** — one widget's `error` renders in place; the grid keeps working.
4. **Drag reorder** — `reorderable` + `storageKey`; order is stored by widget id and reported through `onLayoutChange`.
5. **Custom range** — choosing 自定义 reveals two date inputs; the range overrides the token.

## Hard constraints

- Widget ids must be unique; a duplicate collapses the saved order.
- `colSpan` is clamped to the current column count (1–4).
- A widget's `component` is a host element or render prop, never a URL.
- Sparklines need at least two numeric points; a flat series renders on the midline.

## Accessibility

- Period buttons are `aria-pressed`; the group is labelled 时间范围.
- Refresh buttons have an accessible name (刷新).
- Reordering is drag-only in v1; provide an alternate order via `onLayoutChange` if the host needs keyboard reordering.
- Widget states reuse the announced status/alert roles.

## Theming

`--fc-dashboard-bg`, `--fc-dashboard-gap`, `--fc-kpi-card-bg`,
`--fc-kpi-card-border`, `--fc-kpi-value-color`, `--fc-kpi-label-color`,
`--fc-kpi-trend-up-color`, `--fc-kpi-trend-down-color`,
`--fc-kpi-sparkline-color`, `--fc-widget-bg`, `--fc-widget-border`,
`--fc-widget-radius`, `--fc-widget-min-height`.

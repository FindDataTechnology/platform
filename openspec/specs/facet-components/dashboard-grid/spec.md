# facet-components/dashboard-grid Specification

## Purpose
Provides a responsive dashboard grid layout with standardized KPI metric cards and widget slots, so any service can assemble an operations dashboard by declaring widgets instead of hand-writing CSS grid layouts.

## Requirements

### Requirement: Responsive CSS grid layout
The `DashboardGrid` component SHALL render a CSS grid with configurable columns (default: 1 col <640px, 2 col 640-1024px, 3 col 1024-1440px, 4 col ≥1440px); accept `colSpan`/`rowSpan` per widget; and maintain consistent gap (`--fc-dashboard-gap`).

#### Scenario: Grid adapts columns at breakpoints
- **WHEN** viewport is 1200px
- **THEN** grid shows 3 columns; widget with `colSpan: 2` occupies 2 columns

### Requirement: KPIRow metric card component
The `KPIRow` component SHALL render a row of metric cards; each card accepts `label`, `value`, `trend` (up/down/neutral + percentage), `prefix`/`suffix`, `sparkline` data (optional), and `action` (optional link); cards use shared CSS variables for colors, typography, and spacing.

#### Scenario: KPIRow renders metrics with trends
- **WHEN** config `[{label: "总密钥", value: 128, trend: {dir: "up", pct: 12}}, {label: "活跃", value: 96}]`
- **THEN** renders two cards: "总密钥 128 ↑12%" and "活跃 96"; both use `--fc-kpi-value-color`, `--fc-kpi-trend-up-color`

### Requirement: Sparkline mini charts
The `KPIRow` SHALL optionally render a tiny inline sparkline (using ECharts or SVG path) when `sparkline: number[]` provided; no external chart library required for basic line; responsive to container width.

#### Scenario: Sparkline renders inline trend
- **WHEN** `sparkline: [10, 12, 15, 13, 18, 22, 20]`
- **THEN** renders a 60×20px line chart showing upward trend; color uses `--fc-kpi-sparkline-color`

### Requirement: Widget slot system
The `DashboardGrid` SHALL accept a `widgets` array where each widget declares `component` (React element or lazy-loaded), `colSpan`, `rowSpan`, `minHeight`, and `refreshInterval`; grid renders each widget in its slot; widgets receive `refresh()` prop for manual refresh.

#### Scenario: Custom widget renders in grid slot
- **WHEN** `widgets: [{component: <MyChart />, colSpan: 2, rowSpan: 1}]`
- **THEN** MyChart renders in a 2-col wide slot; receives `refresh()` prop

### Requirement: Widget loading/error/empty states
Each widget slot SHALL automatically wrap its component with the shared `States` primitives: show skeleton while widget's `loading` prop true; show error state with retry when `error` prop set; show empty when `empty` prop true.

#### Scenario: Widget shows skeleton while loading
- **WHEN** widget has `loading=true`
- **THEN** slot renders skeleton matching widget's `minHeight`

### Requirement: Drag-to-rearrange (optional)
The `DashboardGrid` SHALL optionally support drag-and-drop reordering of widgets via `reorderable: true`; persist layout to localStorage; emit `onLayoutChange(newWidgets)` for server persistence.

#### Scenario: User drags widget to new position
- **WHEN** `reorderable=true`, user drags widget A below widget B
- **THEN** layout updates visually; `onLayoutChange` emits new order; localStorage saves layout

### Requirement: Period selector for time-bound dashboards
The `DashboardGrid` SHALL optionally render a period selector (今日/本周/本月/自定义) in the toolbar; selected period passed to all widgets via `period` prop; URL-synced via `useFilterSync`.

#### Scenario: Period selector updates all widgets
- **WHEN** user selects "本月"
- **THEN** all widgets receive `period={start: "2026-12-01", end: "2026-12-31"}`; URL adds `?period=this-month`

### Requirement: CSS variable theming
All dashboard components SHALL use semantic CSS variables (`--fc-dashboard-bg`, `--fc-dashboard-gap`, `--fc-kpi-card-bg`, `--fc-kpi-card-border`, `--fc-kpi-value-color`, `--fc-kpi-label-color`, `--fc-kpi-trend-up-color`, `--fc-kpi-trend-down-color`, `--fc-kpi-sparkline-color`, `--fc-widget-bg`, `--fc-widget-border`), so host sites theme dashboards without source changes.

#### Scenario: Host variables change KPI card appearance
- **WHEN** host sets `--fc-kpi-card-bg: #1e1e2e; --fc-kpi-value-color: #a6e3a1`
- **THEN** KPI cards have dark background with green values

### Requirement: Agent-readable input schema
The component SHALL ship `dashboard-grid.schema.json` describing the full configuration (grid columns, KPIRow metrics, widgets array, period selector, reorderable), so agents can generate dashboards from a resource's metric definitions.

#### Scenario: Schema validates a complete dashboard configuration
- **WHEN** agent validates config with kpis array, widgets array, gridColumns
- **THEN** valid config passes; invalid widget components or missing required KPI fields fail with specific error

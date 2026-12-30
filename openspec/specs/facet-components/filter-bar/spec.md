# facet-components/filter-bar Specification

## Purpose
Provides a declarative filter bar that renders filter inputs from a schema, automatically synchronizes filter state with URL query parameters, and emits filter changes, so every list page gets consistent, bookmarkable, shareable filtering without custom code.

## Requirements

### Requirement: Declarative filter schema
The component SHALL accept a filter definition array describing each filter's key, label, type (text/select/multi-select/date-range/number-range/boolean), options (for select types), placeholder, and default value; and render the appropriate input for each.

#### Scenario: Filter schema renders correct input types
- **WHEN** schema defines `[{key: "status", type: "select", options: ["all","active","inactive"]}, {key: "name", type: "text"}]`
- **THEN** filter bar renders a select for status and a text input for name

### Requirement: Automatic URL synchronization
The component SHALL synchronize filter values to URL query parameters (e.g., `?status=active&name=foo`) on every change; read initial filters from URL on mount; and support `replaceState` vs `pushState` mode for history behavior.

#### Scenario: Filter change updates URL
- **WHEN** user selects status="active" in filter bar
- **THEN** URL becomes `?status=active` (pushState); browser back button restores previous filter

### Requirement: Debounced text input
The component SHALL debounce text-type filters at 300ms before updating URL and emitting change, so typing doesn't trigger excessive fetches.

#### Scenario: Text filter debounces before emit
- **WHEN** user types "api" in name filter
- **THEN** URL and `onFilterChange` emit only after 300ms pause

### Requirement: Clear all filters action
The component SHALL render a "清空筛选" button when any filter has a non-default value; clicking it resets all filters to defaults and updates URL.

#### Scenario: Clear button resets all filters
- **WHEN** status="active", name="foo", user clicks "清空筛选"
- **THEN** status returns to "all", name clears; URL becomes `?` (empty query)

### Requirement: Active filter pills
The component SHALL render removable pills for each active filter (showing label + value); clicking a pill's remove icon resets that filter only.

#### Scenario: Active filter pills show and allow removal
- **WHEN** status="active", name="foo"
- **THEN** pills show "状态: 活跃 ✕" and "名称: foo ✕"; clicking name pill's ✕ clears name only

### Requirement: Collapsible advanced filters
The component SHALL support `advanced: true` on filter definitions; render basic filters inline; show "高级筛选" toggle that expands/collapses advanced filters; persist collapsed state in localStorage.

#### Scenario: Advanced filters collapse by default
- **WHEN** schema has 3 basic + 2 advanced filters
- **THEN** basic 3 render inline; "高级筛选" button shows; clicking expands advanced filters

### Requirement: Date range and number range presets
The component SHALL support `type: "date-range"` and `type: "number-range"` with optional `presets` array (e.g., "今天", "最近 7 天", "本月"); clicking a preset sets the range and updates URL.

#### Scenario: Date range preset sets values
- **WHEN** filter has `presets: [{label: "最近 7 天", value: {start: -7d, end: "now"}}]` and user clicks it
- **THEN** date inputs fill with 7 days ago to today; URL updates with ISO dates

### Requirement: Server-side filter value fetching (for select options)
The component SHALL support `asyncOptions: (search) => Promise<Option[]>` on select/multi-select filters; show loading skeleton while fetching; cache results for session.

#### Scenario: Async select fetches options on open
- **WHEN** user opens a select with `asyncOptions`, types "user"
- **THEN** component calls `asyncOptions("user")`, shows skeleton, then renders returned options

### Requirement: CSS variable theming
The component SHALL use semantic CSS variables (`--fc-filter-gap`, `--fc-filter-input-bg`, `--fc-filter-pill-bg`, `--fc-filter-pill-hover`, `--fc-filter-advanced-border`), so host sites theme it without source changes.

#### Scenario: Host variables change pill appearance
- **WHEN** host sets `--fc-filter-pill-bg: #dbeafe; --fc-filter-pill-hover: #bfdbfe`
- **THEN** active filter pills use those blues

### Requirement: Agent-readable input schema
The component SHALL ship `filter-bar.schema.json` describing the full configuration (filters, syncMode, debounceMs, presets, asyncOptions), so agents can generate filter bars from a resource's searchable fields.

#### Scenario: Schema validates a complete filter configuration
- **WHEN** agent validates config with filters array, syncMode="push"
- **THEN** valid config passes; invalid filter types or missing required fields fail with specific error

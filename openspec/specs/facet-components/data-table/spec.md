# facet-components/data-table Specification

## Purpose
Provides a standard table component that consumes server-side data with declarative column, filter, sort, pagination, row action, and bulk action definitions, so any list page in any service can be built by configuration instead of hand-written fetch/render logic.

## Requirements

### Requirement: Declarative column definition
The component SHALL accept a column definition array describing each column's key, header, value accessor or render function, width, alignment, and optional cell component, so the table renders correctly without hand-written JSX per column.

#### Scenario: Column array renders correct headers and cells
- **WHEN** consumer provides columns `[{key: "name", header: "名称"}, {key: "status", header: "状态", render: badgeRenderer}]` and data rows
- **THEN** table renders headers "名称" and "状态", and each row's status cell uses `badgeRenderer`

### Requirement: Server-side pagination
The component SHALL accept current page, page size, and total count; render pagination controls; and emit a page-change event with the new page and size, so the consumer controls data fetching.

#### Scenario: Pagination control emits page change
- **WHEN** user clicks page 3 in a 50-row table with pageSize=10
- **THEN** component emits `onPageChange({page: 3, pageSize: 10})`

### Requirement: Server-side sorting
The component SHALL render sortable column headers when column defines `sortable: true`; emit a sort-change event with column key and direction; and reflect current sort state in header icons.

#### Scenario: Clicking sortable header emits sort change
- **WHEN** user clicks "创建时间" header which has `sortable: true`
- **THEN** component emits `onSortChange({key: "createdAt", direction: "desc"})` and header shows descending icon

### Requirement: Declarative filter bar integration
The component SHALL accept a `FilterBar` configuration (or render a composed `FilterBar` child), synchronize filter values to URL query parameters via `useFilterSync`, and emit filter-change events, so list pages get consistent filter UX without custom code.

#### Scenario: Filter change updates URL and emits event
- **WHEN** user selects status="active" in the filter bar
- **THEN** URL updates to `?status=active` and component emits `onFilterChange({status: "active"})`

### Requirement: Row actions with confirmation
The component SHALL accept a `rowActions` array defining label, variant (default/destructive), confirmation requirement, and handler; render an action menu per row; and for destructive actions show an inline confirmation step before invoking the handler.

#### Scenario: Destructive action shows confirmation then calls handler
- **WHEN** consumer defines `rowActions: [{label: "删除", variant: "destructive", confirm: true, onClick: handleDelete}]` and user clicks "删除" on a row
- **THEN** an inline confirmation dialog appears; after user confirms, `handleDelete(row.id)` is called

### Requirement: Bulk actions with selection
The component SHALL support row selection via checkbox column; accept a `bulkActions` array similar to row actions; show bulk action bar when rows are selected; and pass selected row IDs to the handler.

#### Scenario: Bulk delete passes selected IDs to handler
- **WHEN** user selects 3 rows and clicks bulk "删除" which has `confirm: true`
- **THEN** confirmation shows count "删除 3 项"; on confirm, `handleBulkDelete([id1, id2, id3])` is called

### Requirement: Loading, empty, and error states
The component SHALL render a skeleton loader when `loading=true`, an empty state with customizable illustration/message/action when `data.length === 0 && !loading`, and an error state with retry action when `error` is set, using the shared `States` primitives.

#### Scenario: Empty state shows illustration and action
- **WHEN** `data=[]`, `loading=false`, `error=null`, and `emptyState={{message: "暂无密钥", action: {label: "新建", onClick: create}}}`
- **THEN** renders empty illustration with "暂无密钥" and a "新建" button that calls `create()`

### Requirement: Virtualization for large datasets
The component SHALL optionally support row virtualization via a `virtualized` prop; when enabled, only visible rows render, so tables with thousands of rows stay performant.

#### Scenario: Virtualized table renders only visible rows
- **WHEN** `virtualized=true`, `data` has 10000 rows, viewport shows 20 rows
- **THEN** only ~20 row DOM nodes exist; scrolling updates rendered rows without full re-render

### Requirement: Keyboard navigation and accessibility
The component SHALL support keyboard row navigation (arrow keys), row selection (Space), action menu opening (Enter), and proper ARIA roles (grid, row, columnheader, menu), so it meets WCAG AA without consumer effort.

#### Scenario: Arrow keys move focus between rows
- **WHEN** user presses ArrowDown in a focused table
- **THEN** focus moves to next row; screen reader announces row content

### Requirement: CSS variable theming
The component SHALL use only semantic CSS variables (`--fc-table-border`, `--fc-table-header-bg`, `--fc-row-hover-bg`, `--fc-selected-bg`, etc.) for all colors, borders, spacing, and radii, so each consuming site injects its own theme via root variables without modifying component source.

#### Scenario: Site theme variables change table appearance
- **WHEN** host sets `--fc-table-header-bg: #1e3a8a; --fc-row-hover-bg: #eff6ff` on `:root`
- **THEN** table header uses that blue background; row hover uses that light blue

### Requirement: Agent-readable input schema
The component SHALL ship a JSON Schema file (`data-table.schema.json`) describing the full configuration shape (columns, pagination, sorting, filters, rowActions, bulkActions, states), so agents can validate and generate configurations programmatically.

#### Scenario: Schema validates a valid configuration
- **WHEN** agent validates config against `data-table.schema.json`
- **THEN** valid config passes; missing required fields (e.g., columns) fails with specific error

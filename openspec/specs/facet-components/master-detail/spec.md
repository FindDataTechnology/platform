# facet-components/master-detail Specification

## Purpose
Provides the canonical list-plus-detail pattern (master-detail) as a single composed component: a DataTable on the left, a detail drawer or full-page detail on the right, with synchronized selection, URL deep-linking, and CRUD operations (create/edit/delete) built in, so the most common admin page shape requires zero custom layout code.

## Requirements

### Requirement: Two-pane layout with responsive breakpoint
The component SHALL render a side-by-side layout (list left, detail right) on viewports ≥1024px; collapse to list-only with drawer detail on smaller viewports; and maintain the same selection state across both modes.

#### Scenario: Desktop shows two panes, mobile shows drawer
- **WHEN** viewport width is 1200px
- **THEN** list and detail render side by side
- **WHEN** viewport width is 768px
- **THEN** list fills screen; selecting a row opens detail in a drawer from the right

### Requirement: Selection synchronized with URL
The component SHALL reflect the selected row's ID in the URL (e.g., `/keys/key-123`); restoring the URL restores the selection and opens the detail; clearing selection returns to list-only URL.

#### Scenario: Deep link opens specific detail
- **WHEN** user navigates to `/keys/key-123`
- **THEN** list loads, row `key-123` is selected, and detail pane shows its data

### Requirement: Create action opens empty detail in edit mode
The component SHALL provide a "新建" action in the list toolbar; clicking it opens the detail pane in create mode with an empty form (using `FormDialog`); on submit, the new row appears in the list and becomes selected.

#### Scenario: Create flow adds row and selects it
- **WHEN** user clicks "新建", fills form, submits successfully
- **THEN** list refreshes, new row is selected, detail shows the created record

### Requirement: Edit action opens detail in edit mode
The component SHALL render an "编辑" action in the detail toolbar; clicking it switches the detail to edit mode (using `FormDialog` prefilled with current data); on submit, detail updates and list row reflects changes.

#### Scenario: Edit flow updates detail and list
- **WHEN** user clicks "编辑", modifies fields, submits successfully
- **THEN** detail shows updated data; list row updates inline

### Requirement: Delete action with confirmation
The component SHALL render a "删除" action in the detail toolbar (destructive variant); clicking it shows inline confirmation; on confirm, calls delete handler, removes row from list, clears selection, and returns to list-only view.

#### Scenario: Delete removes row and clears selection
- **WHEN** user clicks "删除", confirms in dialog
- **THEN** `onDelete(id)` called; row removed from list; URL returns to `/keys`; detail closes

### Requirement: Detail content slot with default read-only view
The component SHALL accept a `detailContent` render prop receiving the selected row data; default renders a read-only key-value grid using the same column definitions as the list; consumer can fully customize.

#### Scenario: Default detail view shows all columns as key-value
- **WHEN** `detailContent` not provided, row has `{id: "k1", name: "API Key", status: "active"}`
- **THEN** detail renders "ID: k1", "名称: API Key", "状态: active" with status badge

### Requirement: Optimistic updates for create/edit/delete
The component SHALL support an `optimistic` mode where create/edit/delete updates the local list immediately before server response; on error, rolls back and shows error toast; on success, confirms with server data.

#### Scenario: Optimistic edit shows immediate feedback
- **WHEN** `optimistic=true`, user edits name, submits
- **THEN** list row updates instantly; if server rejects, row reverts and error toast appears

### Requirement: Keyboard shortcuts for common actions
The component SHALL support `N` for new, `E` for edit (when detail open), `Delete` for delete (when row selected), `Escape` to close drawer/clear selection, without consumer wiring.

#### Scenario: Pressing N opens create mode
- **WHEN** user presses `N` while list is focused
- **THEN** detail opens in create mode

### Requirement: CSS variable theming
The component SHALL use semantic CSS variables for all layout, spacing, colors, and drawer/panel styling (`--fc-md-gap`, `--fc-md-drawer-width`, `--fc-md-panel-bg`, `--fc-md-divider`), so host sites theme it without source changes.

#### Scenario: Host variables control drawer width
- **WHEN** host sets `--fc-md-drawer-width: 480px`
- **THEN** detail drawer opens at 480px on mobile

### Requirement: Agent-readable input schema
The component SHALL ship `master-detail.schema.json` describing the full configuration (list config extending DataTable, detailContent, create/edit/delete handlers, optimistic flag, shortcuts), so agents can generate complete admin pages from a resource definition.

#### Scenario: Schema validates a complete master-detail config
- **WHEN** agent validates config with listConfig, detailContent, onCreate, onUpdate, onDelete
- **THEN** valid config passes; missing required handlers fails with specific error

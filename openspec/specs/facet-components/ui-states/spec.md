# facet-components/ui-states Specification

## Purpose
Provides the four universal UI states (empty, loading, error, confirmation) as composable primitives, plus the action menu (row-level and bulk) with built-in destructive confirmation, so every page handles these states consistently without custom code.

## Requirements

### Requirement: EmptyState component
The `EmptyState` component SHALL accept `illustration` (icon name or custom node), `title`, `description`, `action` (label + onClick), and `secondaryAction`; render centered with consistent spacing; support `size: "sm" | "md" | "lg"` controlling illustration size and text scale.

#### Scenario: Empty state with action button
- **WHEN** `EmptyState` receives `title="暂无数据"`, `description="点击新建创建第一条"`, `action={{label: "新建", onClick: handleCreate}}`
- **THEN** renders illustration, title, description, and "新建" button; clicking calls `handleCreate`

### Requirement: LoadingState component
The `LoadingState` component SHALL render a skeleton loader matching the expected content shape: `table` (rows with shimmer cells), `card` (card skeleton), `list` (list item skeletons), `chart` (chart area skeleton), or `full` (full-page spinner); accept `rows` count for table/list; use CSS variable `--fc-skeleton-bg` and `--fc-skeleton-highlight` for shimmer animation.

#### Scenario: Table skeleton shows row count
- **WHEN** `LoadingState` receives `type="table", rows=5`
- **THEN** renders 5 skeleton rows with shimmering cells; no layout shift when data arrives

### Requirement: ErrorState component
The `ErrorState` component SHALL accept `message`, `code` (optional error code), `onRetry` (retry handler), `onDismiss` (dismiss handler), and `details` (collapsible technical details); render with destructive color; support `retryable: boolean` controlling whether retry button shows.

#### Scenario: Retryable error shows retry button
- **WHEN** `ErrorState` receives `message="加载失败"`, `onRetry=reload`, `retryable=true`
- **THEN** renders error icon, message, and "重试" button; clicking calls `reload()`

### Requirement: ConfirmDialog component
The `ConfirmDialog` component SHALL accept `title`, `description`, `confirmLabel`, `cancelLabel`, `variant: "default" | "destructive"`, `onConfirm`, `onCancel`; render as accessible dialog (ARIA role=alertdialog); trap focus; close on Escape; `variant="destructive"` uses destructive colors for confirm button.

#### Scenario: Destructive confirm shows red confirm button
- **WHEN** `ConfirmDialog` receives `variant="destructive"`, `confirmLabel="删除"`
- **THEN** confirm button has `--fc-confirm-destructive-bg` background; cancel button is secondary

### Requirement: ActionMenu component (row-level)
The `ActionMenu` component SHALL accept `items` array with `label`, `icon`, `variant: "default" | "destructive"`, `disabled`, `confirm` (boolean or confirm config), `onClick`, `divider`; render as dropdown menu anchored to trigger button; for `confirm=true`, show inline `ConfirmDialog` before calling `onClick`; support keyboard navigation (ArrowUp/Down, Enter, Escape).

#### Scenario: Destructive action shows confirmation
- **WHEN** item `{label: "删除", variant: "destructive", confirm: true, onClick: handleDelete}` and user clicks it
- **THEN** ConfirmDialog opens with "确定要删除吗？"; on confirm, `handleDelete()` called

### Requirement: BulkActionBar component
The `BulkActionBar` component SHALL appear fixed at bottom when `selectedCount > 0`; show `selectedCount` and `items` (same shape as ActionMenu); support `onClearSelection`; render with `--fc-bulk-bar-bg`, `--fc-bulk-bar-border`; animate slide-in/out.

#### Scenario: Bulk bar shows count and actions
- **WHEN** user selects 3 rows, `items=[{label: "批量删除", variant: "destructive", confirm: true, onClick: bulkDelete}]`
- **THEN** bar shows "已选择 3 项" and "批量删除" button; clicking opens confirm, then calls `bulkDelete(selectedIds)`

### Requirement: Inline confirmation for destructive actions
Both `ActionMenu` and `BulkActionBar` SHALL support inline confirmation (not a full dialog) for destructive actions: when `confirm: true`, the action button is replaced by a confirmation pair (确认/取消) in the same menu position; clicking 确认 calls handler, 取消 reverts.

#### Scenario: Inline confirmation replaces button
- **WHEN** user clicks "删除" in ActionMenu with `confirm: true`
- **THEN** "删除" button replaced by "确认" (destructive) + "取消" (secondary); clicking 确认 calls handler

### Requirement: CSS variable theming
All state components SHALL use semantic CSS variables (`--fc-empty-illustration-color`, `--fc-empty-title-color`, `--fc-skeleton-bg`, `--fc-skeleton-highlight`, `--fc-error-bg`, `--fc-error-color`, `--fc-error-border`, `--fc-confirm-bg`, `--fc-confirm-destructive-bg`, `--fc-bulk-bar-bg`, `--fc-bulk-bar-border`), so host sites theme them without source changes.

#### Scenario: Host variables change destructive confirm color
- **WHEN** host sets `--fc-confirm-destructive-bg: #dc2626`
- **THEN** destructive confirm buttons use that red

### Requirement: Agent-readable input schema
The component SHALL ship `ui-states.schema.json` describing the full configuration for each state primitive and action menu/bulk bar, so agents can generate consistent state handling from a page's error/empty/loading scenarios.

#### Scenario: Schema validates a complete state configuration
- **WHEN** agent validates config with emptyState, loadingState, errorState, actionMenu items
- **THEN** valid config passes; invalid variants or missing required handlers fail with specific error

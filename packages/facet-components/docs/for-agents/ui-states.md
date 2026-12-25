---
id: ui-states
version: 1.1.1
capabilities:
  can:
    - render empty, loading, error, confirm, action menu and bulk bar surfaces
    - announce loading/errors to assistive technology
    - ask for confirmation inline before a destructive action
  cannot:
    - choose copy — every string is host-supplied
    - replace a page-level error boundary
    - animate beyond the shared keyframes
  constraints:
    - ConfirmDialog is modal and focus-trapped; do not nest another modal
    - ActionMenu needs an accessible label for its trigger
    - one bulk bar per list
---

# UI states

## Purpose

Six surfaces every list page needs and every page used to hand-write: empty,
loading, error, confirmation, row action menu and bulk action bar. They are
appearance-free — colour comes from `--fc-*` variables — so hosts theme instead
of fork.

## When to use

- Any list or detail pane that can be empty, loading or failed.
- Any destructive action that needs one confirmation.
- Any row that needs more than one action.

## When NOT to use

- A full-page 404/500 (that is routing, not a component state).
- A persistent banner for system status (use a notice).
- A menu of navigation links (use a nav/menu primitive).

## Minimal config example

```json
{ "kind": "empty", "title": "还没有密钥", "description": "创建第一个密钥开始调用。" }
```

## Full config example

```json
{
  "kind": "bulk-bar",
  "selectedCount": 3,
  "items": [
    { "label": "导出" },
    { "label": "删除", "variant": "destructive", "confirm": true }
  ]
}
```

## Common patterns

1. **Empty → first action** — `EmptyState` takes a primary and a secondary action; the primary is the create path.
2. **Error → retry** — `ErrorState` shows code, message and a retry button; pass `retryable: false` for terminal failures.
3. **Destructive confirm** — `ConfirmDialog variant="destructive"`; `pending` keeps the dialog open while the request runs.
4. **Row menu** — `ActionMenu` items support `confirm`; a confirm replaces the item row with 确认/取消.
5. **Bulk workflow** — `BulkActionBar` is fixed to the bottom, reports `{ids, rows}`, and clears selection explicitly.

## Hard constraints

- Never nest a ConfirmDialog inside another dialog; one modal at a time.
- `ActionMenu` must have a `label` (accessible name) even when the trigger is an icon.
- `BulkActionBar` requires `onClearSelection`; selection is owned by the table.
- Loading types are `table|card|list|chart|full`; there is no spinner-only state.

## Accessibility

- Loading uses `role="status" aria-live="polite"`; errors use `role="alert"`.
- ConfirmDialog is `role="alertdialog" aria-modal`, starts on the cancel button, traps Tab and closes on Escape.
- Menu items are `role="menuitem"`; ArrowUp/Down wrap, Home/End jump, Enter/Space activate, Escape closes.
- The bulk bar is a labelled `role="region"`.

## Theming

`--fc-empty-*`, `--fc-skeleton-bg`, `--fc-skeleton-highlight`,
`--fc-error-color`, `--fc-error-bg`, `--fc-error-border`,
`--fc-confirm-bg`, `--fc-confirm-destructive-bg`,
`--fc-bulk-bar-bg`, `--fc-bulk-bar-border`, `--fc-menu-bg`, `--fc-menu-shadow`.

---
id: master-detail
version: 1.1.0
capabilities:
  can:
    - place a detail pane beside the list above a breakpoint and in a drawer below it
    - deep-link the selection as /keys/key-123 or ?id=key-123
    - wire create/edit dialogs and delete confirmation to host handlers
  cannot:
    - own routing — pass onNavigate when a router is in charge
    - render more than one detail pane at a time
    - define its own detail layout; the host supplies detailContent
  constraints:
    - rowKey must match the id used in the URL
    - detailContent receives the selected row or null
    - formFields are required for create/edit shortcuts to appear
---

# MasterDetail

## Purpose

The list-plus-detail shape that most admin pages converge on: pick a row, read
and edit it without leaving the list. It composes DataTable, FormDialog,
ConfirmDialog and the state primitives, so a page supplies data and handlers and
nothing else.

## When to use

- A collection where reading one record is as common as scanning the list.
- Records are edited in place (keys, services, model configs).
- The detail has more fields than fit in a row.

## When NOT to use

- The detail is a full page with its own navigation (use a route instead).
- Rows are independent and edits are rare (a row action menu is enough).
- The list is a dashboard; there is no single "current record".

## Minimal config example

```json
{
  "list": {
    "columns": [
      { "key": "name", "header": "名称" },
      { "key": "status", "header": "状态" }
    ]
  }
}
```

## Full config example

The panel fetches nothing and names no endpoints: rows come from a data hook
(`useResource`/`useServerTable`) passed in as `data`, and create/update/delete
go through host handlers (`onCreate`/`onUpdate`/`onDelete`) — a config never
carries `dataEndpoint`/`createEndpoint`/`updateEndpoint`/`deleteEndpoint`.

```json
{
  "list": {
    "columns": [
      { "key": "name", "header": "密钥名称", "sortable": true },
      { "key": "prefix", "header": "前缀", "mono": true }
    ]
  },
  "rowKey": "id",
  "basePath": "/keys",
  "formFields": [
    { "key": "name", "label": "名称", "type": "text", "required": true },
    { "key": "scopes", "label": "权限", "type": "select" }
  ],
  "detailMode": "auto",
  "breakpoint": 1024,
  "showShortcutHints": true
}
```

## Common patterns

1. **Deep links** — set `basePath: "/keys"`; selection becomes `/keys/key-123` and survives reload and back/forward.
2. **Router-owned navigation** — provide `onNavigate(url)` and call your router instead of `history.pushState`.
3. **Drawer on laptops** — `detailMode: "drawer"`, `drawerWidth: 520`; the list stays full width.
4. **Keyboard-first triage** — `N` new, `E` edit, `Delete` delete, `Esc` close; shortcuts never fire while typing.
5. **Read-only detail** — omit `formFields`/`onDelete`; the pane renders the row's key-value pairs.

## Hard constraints

- `rowKey` must equal the id encoded in the URL, or selection will not resolve after reload.
- The detail pane renders one record; do not pass a second master list.
- Delete always routes through a confirmation dialog; do not add a second one.
- `detailContent` must be pure rendering — mutations belong in `onUpdate`/`onDelete`.

## Accessibility

- The drawer is `role="dialog"` with `aria-modal`, focus trapped, `Esc` closes.
- The active row carries `aria-current` semantics via the table's active row styling.
- Shortcut hints are visible text, not only a tooltip.

## Theming

`--fc-md-gap`, `--fc-md-drawer-width`, `--fc-md-detail-min-width`,
`--fc-md-panel-bg`, `--fc-md-divider`, `--fc-md-detail-padding`.

---
id: form-dialog
version: 1.1.1
capabilities:
  can:
    - render 8 field types, including repeatable arrays, from a declarative list
    - validate locally (required/pattern/range/length) and optionally via a Zod-style schema
    - show pending, server error and async field-check states
  cannot:
    - host multi-step wizards — one dialog, one submit
    - run arbitrary code from a config; visibleWhen/asyncValidate are named host predicates
    - replace inline page forms for simple search
  constraints:
    - every field key must be unique within its level
    - hidden (visibleWhen=false) fields are neither validated nor submitted
    - array item errors are keyed field.index.subfield
---

# FormDialog

## Purpose

A modal form whose entire shape is data: fields, validation, visibility, payload
shaping. Validation, payload collection and async checks are pure functions, so
the same rules are testable without rendering.

## When to use

- Creating or editing a record from a list or detail pane.
- The form has 3–20 fields and a clear submit/cancel outcome.
- Server errors (409 conflict, 422 validation) must be shown next to the fields.

## When NOT to use

- A single search input (use FilterBar).
- A long multi-section settings page (use a page, not a modal).
- Wizards with steps and branching (out of scope for v1).

## Minimal config example

```json
{
  "title": "重命名",
  "fields": [{ "key": "name", "label": "名称", "type": "text", "required": true }]
}
```

## Full config example

The submit target is the host's `onSubmit` handler, never a config key: there is
no `submitEndpoint`/`submitMethod` in a config.

```json
{
  "title": "新建密钥",
  "description": "创建后只在本次展示一次完整密钥。",
  "fields": [
    { "key": "name", "label": "名称", "type": "text", "required": true, "validation": { "maxLength": 40 } },
    {
      "key": "scopes",
      "label": "权限",
      "type": "select",
      "required": true,
      "options": [
        { "label": "只读", "value": "read" },
        { "label": "读写", "value": "write" }
      ]
    },
    { "key": "expiresAt", "label": "过期时间", "type": "date" },
    { "key": "stream", "label": "流式输出", "type": "boolean" }
  ],
  "submitLabel": "创建",
  "size": "md",
  "showReset": true
}
```

## Common patterns

1. **Zod on top** — pass `schema`; local rule errors and schema issues merge, and the first message per field wins.
2. **Conditional fields** — `visibleWhen` names a host predicate; hidden fields are dropped from the payload.
3. **Unique-name check** — `asyncValidate` is a host-supplied async field check; debounced 300ms, stale responses cannot overwrite newer ones.
4. **Repeatable rows** — `type: "array"` with nested `fields`, `minItems`/`maxItems`, per-item move/remove.
5. **Conflict handling** — `submitError` shows the 409 body verbatim; the dialog stays open with values intact.

## Hard constraints

- Field keys must be unique per level; array child keys are unique per item.
- Hidden or disabled fields are excluded from both validation and payload.
- Numbers are coerced on submit; empty optional strings are omitted (empty arrays are kept).
- A config cannot inject React nodes or functions; labels are strings.

## Accessibility

- `role="dialog"` + `aria-modal`, labelled by the title, focus trapped, `Esc` cancels.
- Every control has a real `<label for>`; errors use `role="alert"`.
- Required fields mark `*` with `aria-hidden` and set the `required` rule, not only colour.
- Submit stays focusable while pending but is `aria-busy` and disabled.

## Theming

`--fc-form-gap`, `--fc-field-gap`, `--fc-input-bg`, `--fc-input-border`,
`--fc-input-focus-ring`, `--fc-label-color`, `--fc-help-color`,
`--fc-error-color`, `--fc-dialog-bg`, `--fc-dialog-radius`.

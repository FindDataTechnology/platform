# facet-components/form-dialog Specification

## Purpose
Provides a declarative form component that generates a complete create/edit dialog from a field schema (Zod or JSON Schema), handling validation, submission, loading states, and optimistic updates, so forms never need to be hand-written.

## Requirements

### Requirement: Field schema drives entire form
The component SHALL accept a field definition array describing each field's key, label, type (text/textarea/select/number/date/boolean/file), validation rules, placeholder, help text, and conditional visibility; and render the appropriate input component for each.

#### Scenario: Field array renders correct input types
- **WHEN** schema defines `[{key: "name", type: "text", required: true}, {key: "enabled", type: "boolean"}]`
- **THEN** form renders a required text input for "name" and a toggle switch for "enabled"

### Requirement: Zod schema validation with inline errors
The component SHALL accept a Zod schema (or JSON Schema) for validation; validate on blur and on submit; show inline error messages under each invalid field; and disable submit while invalid.

#### Scenario: Required field shows error on blur
- **WHEN** field `name` has `required: true`, user focuses then blurs without entering value
- **THEN** inline error "名称不能为空" appears under the field; submit stays disabled

### Requirement: Submit handler with loading and error states
The component SHALL accept an `onSubmit(values)` async handler; show loading spinner in submit button while pending; on error, show error toast and keep dialog open with values intact; on success, close dialog and call `onSuccess(response)`.

#### Scenario: Submit shows loading then closes on success
- **WHEN** user clicks submit, handler takes 800ms then resolves
- **THEN** button shows spinner for 800ms; dialog closes; `onSuccess` called with response

### Requirement: Prefill for edit mode
The component SHALL accept `initialValues` object; populate all fields on mount; mark form as dirty only after user changes a value; and support `reset()` to restore initial values.

#### Scenario: Edit mode prefill shows existing data
- **WHEN** `initialValues={name: "旧名称", enabled: true}`
- **THEN** form opens with "旧名称" in text input and toggle on; dirty=false until user types

### Requirement: Conditional field visibility
The component SHALL support `visibleWhen` on each field (function receiving current form values returning boolean); hidden fields are excluded from validation and submission.

#### Scenario: Conditional field appears when condition met
- **WHEN** field `apiKey` has `visibleWhen: (v) => v.type === "custom"` and user selects type="custom"
- **THEN** `apiKey` input appears; when type changes back, `apiKey` hides and its value is not submitted

### Requirement: Field arrays (repeatable groups)
The component SHALL support `type: "array"` fields with nested field definitions; render add/remove/reorder buttons; validate each item; and submit as array.

#### Scenario: Array field allows dynamic items
- **WHEN** schema defines `tags: {type: "array", fields: [{key: "value", type: "text"}]}`
- **THEN** form shows tag list with "添加标签" button; each tag has remove icon; submit sends `tags: [{value: "a"}, {value: "b"}]`

### Requirement: Async validation (unique check, etc.)
The component SHALL support `asyncValidate` on fields (function returning Promise<string|null>); debounce at 300ms; show pending indicator; show error message on rejection.

#### Scenario: Async unique check shows error
- **WHEN** `name` field has `asyncValidate: checkNameUnique`, user types "existing"
- **THEN** after 300ms debounce, "名称已存在" appears; submit disabled until valid

### Requirement: Dialog sizing variants
The component SHALL support `size: "sm" | "md" | "lg" | "xl" | "full"` controlling dialog width; default `md` (560px); `full` uses 95vw for complex forms.

#### Scenario: Size prop controls dialog width
- **WHEN** `size="lg"` (720px)
- **THEN** dialog renders at 720px max-width

### Requirement: CSS variable theming
The component SHALL use semantic CSS variables for all form styling (`--fc-form-gap`, `--fc-field-gap`, `--fc-input-bg`, `--fc-input-border`, `--fc-input-focus-ring`, `--fc-error-color`, `--fc-label-color`, `--fc-help-color`), so host sites theme forms without source changes.

#### Scenario: Host variables change input appearance
- **WHEN** host sets `--fc-input-border: 2px solid #1d4ed8; --fc-input-focus-ring: 0 0 0 3px #1d4ed8`
- **THEN** inputs have blue border and blue focus ring

### Requirement: Agent-readable input schema
The component SHALL ship `form-dialog.schema.json` describing the full configuration (fields, validation schema, initialValues, onSubmit, onSuccess, size, conditional logic), so agents can generate forms from a resource's field definitions.

#### Scenario: Schema validates a complete form configuration
- **WHEN** agent validates config with fields array, zod schema, onSubmit handler
- **THEN** valid config passes; invalid field types or missing required handlers fail with specific error

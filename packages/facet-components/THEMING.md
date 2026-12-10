# Theming

The package ships one CSS file that contains **declarations only**: custom
properties and five keyframes. There is not a single component selector, so there
is nothing to override and nothing to fork. Components read variables at paint
time with `var(--fc-…)`.

## Two layers

**Layer 1 — semantic.** Colour, radius, spacing, type, shadow, motion, controls,
z-index. Change these and the whole package follows:

```css
:root {
  --fc-color-primary: #7c3aed;
  --fc-color-primary-hover: #6d28d9;
  --fc-color-primary-soft: rgb(124 58 237 / 0.12);
  --fc-radius: 4px;
  --fc-spacing: 6px;
  --fc-font-sans: "Inter", system-ui, sans-serif;
}
```

**Layer 2 — component-scoped.** Every component has a block of variables derived
from Layer 1, so a host can adjust one surface without touching the palette:

```css
[data-fc-theme="compact"] {
  --fc-table-header-padding-y: 6px;
  --fc-cell-padding-y: 6px;
  --fc-md-drawer-width: 420px;
  --fc-dashboard-gap: 12px;
}
```

A component variable always defaults to a Layer 1 variable, so overriding either
layer works.

## Where to set them

All three selectors are equivalent scopes:

```css
:root { … }          /* the whole app */
.fc-theme { … }      /* a subtree */
[data-fc-theme] { … }/* any element carrying the attribute, value irrelevant */
```

Nesting works: put `data-fc-theme` on a settings panel to give it a denser table
without affecting the rest of the app.

## Dark theme

There is no built-in dark theme because the package must not guess a brand. A
host declares one by overriding Layer 1:

```css
[data-fc-theme="dark"] {
  --fc-color-surface: #0f172a;
  --fc-color-surface-muted: #111827;
  --fc-color-surface-hover: #1f2937;
  --fc-color-text: #e5e7eb;
  --fc-color-text-muted: #9ca3af;
  --fc-color-border: #1f2937;
  --fc-color-border-strong: #374151;
  --fc-color-overlay: rgb(0 0 0 / 0.6);
}
```

Every variable derived from these (`--fc-table-header-bg`, `--fc-widget-bg`,
`--fc-input-bg`, …) follows automatically.

## Motion

Reduced motion is a variable change, not a second stylesheet:

```css
@media (prefers-reduced-motion: reduce) {
  :root, .fc-theme, [data-fc-theme] {
    --fc-motion-duration: 0ms;
    --fc-transition: 0ms;
  }
}
```

The package ships exactly this block, so hosts that copy it do not need to.

## Keyframes

Five animations exist: `fc-shimmer`, `fc-fade-in`, `fc-slide-up`, `fc-spin`,
`fc-scale-in`. They are injected once by `MotionStyles` (client only) to keep
`styles.css` selector-free. A host may redefine the same names globally.

## Rules

1. **Do not fork a component to change appearance.** If a variable is missing,
   that is a package bug — add the variable, not a wrapper class.
2. **Do not write `.fc-*` selectors.** Class names are semantic hooks for tests
   and analytics only.
3. **Keep Layer 1 coherent.** Changing `--fc-color-primary` without
   `--fc-color-primary-hover/-soft` produces mismatched hover states.
4. **Per-instance overrides go through a wrapper**, not inline style props:
   `<div data-fc-theme="compact"><DataTable … /></div>`.

## Finding a variable

`src/styles.css` is the source of truth and is grouped by component with comment
headers. The CI test `test/logic/theming.test.ts` extracts every `v("…")` call
from the source and fails if it is not declared, so the file cannot drift.

## Appendix — variable index

Every custom property declared in `src/styles.css` (251 unique names), grouped by the section it is declared in. Declare overrides on `:root`, `.fc-theme`, or `[data-fc-theme]`; never target component classes.

**Layer 1: semantic**

`--fc-primary`, `--fc-color-primary`, `--fc-color-primary-hover`, `--fc-color-primary-fg`, `--fc-color-primary-soft`, `--fc-color-destructive`, `--fc-color-destructive-hover`, `--fc-color-destructive-fg`, `--fc-color-destructive-soft`, `--fc-color-text`, `--fc-color-text-muted`, `--fc-color-text-subtle`, `--fc-color-surface`, `--fc-color-surface-muted`, `--fc-color-surface-raised`, `--fc-color-surface-hover`, `--fc-color-border`, `--fc-color-border-strong`, `--fc-color-success`, `--fc-color-warning`, `--fc-color-info`, `--fc-color-overlay`, `--fc-radius`, `--fc-radius-sm`, `--fc-radius-lg`, `--fc-radius-pill`, `--fc-spacing`, `--fc-font-sans`, `--fc-font-mono`, `--fc-font-size-xs`, `--fc-font-size-sm`, `--fc-font-size-md`, `--fc-font-size-lg`, `--fc-font-size-xl`, `--fc-font-size-2xl`, `--fc-line-height`, `--fc-shadow-sm`, `--fc-shadow-md`, `--fc-shadow-lg`, `--fc-transition`, `--fc-motion-duration`, `--fc-motion-ease`, `--fc-focus-ring`, `--fc-control-height`, `--fc-control-height-sm`, `--fc-control-padding-x`, `--fc-z-menu`, `--fc-z-dialog`, `--fc-z-drawer`, `--fc-z-bulk`, `--fc-skeleton-bg`, `--fc-skeleton-highlight`, `--fc-skeleton-radius`, `--fc-spinner-color`, `--fc-spinner-track`, `--fc-spinner-size`

**Layer 2: ui-states**

`--fc-empty-gap`, `--fc-empty-padding`, `--fc-empty-illustration-color`, `--fc-empty-illustration-size`, `--fc-empty-title-color`, `--fc-empty-title-size`, `--fc-empty-description-color`, `--fc-empty-description-size`, `--fc-error-bg`, `--fc-error-color`, `--fc-error-border`, `--fc-error-icon-color`, `--fc-error-gap`, `--fc-error-padding`, `--fc-error-radius`, `--fc-error-details-color`, `--fc-confirm-bg`, `--fc-confirm-border`, `--fc-confirm-radius`, `--fc-confirm-padding`, `--fc-confirm-title-color`, `--fc-confirm-desc-color`, `--fc-confirm-destructive-bg`, `--fc-confirm-destructive-hover`, `--fc-confirm-destructive-fg`, `--fc-bulk-bar-bg`, `--fc-bulk-bar-border`, `--fc-bulk-bar-color`, `--fc-bulk-bar-shadow`, `--fc-bulk-bar-padding`, `--fc-bulk-bar-radius`, `--fc-bulk-bar-gap`, `--fc-bulk-bar-count-color`

**Layer 2: menu**

`--fc-menu-bg`, `--fc-menu-border`, `--fc-menu-radius`, `--fc-menu-shadow`, `--fc-menu-min-width`, `--fc-menu-padding-y`, `--fc-menu-item-gap`, `--fc-menu-item-padding-x`, `--fc-menu-item-padding-y`, `--fc-menu-item-color`, `--fc-menu-item-hover-bg`, `--fc-menu-item-destructive-color`, `--fc-menu-item-disabled-color`, `--fc-menu-divider`

**Layer 2: data-table**

`--fc-table-bg`, `--fc-table-border`, `--fc-table-radius`, `--fc-table-font-size`, `--fc-table-header-bg`, `--fc-table-header-color`, `--fc-table-header-font-size`, `--fc-table-header-padding-x`, `--fc-table-header-padding-y`, `--fc-table-cell-padding-x`, `--fc-table-cell-padding-y`, `--fc-table-row-height`, `--fc-table-toolbar-gap`, `--fc-table-toolbar-padding`, `--fc-table-state-padding`, `--fc-row-bg`, `--fc-row-hover-bg`, `--fc-row-selected-bg`, `--fc-row-border`, `--fc-row-focus-ring`, `--fc-cell-color`, `--fc-cell-muted-color`, `--fc-cell-mono-font`, `--fc-selected-bg`, `--fc-sort-color`, `--fc-sort-active-color`, `--fc-sort-icon-size`, `--fc-pagination-gap`, `--fc-pagination-color`, `--fc-pagination-bg`, `--fc-pagination-border`, `--fc-pagination-radius`, `--fc-pagination-size`, `--fc-pagination-active-bg`, `--fc-pagination-active-color`, `--fc-pagination-disabled-color`, `--fc-pagination-summary-color`

**Layer 2: filter-bar**

`--fc-filter-gap`, `--fc-filter-row-gap`, `--fc-filter-label-color`, `--fc-filter-label-size`, `--fc-filter-input-bg`, `--fc-filter-input-border`, `--fc-filter-input-color`, `--fc-filter-input-radius`, `--fc-filter-input-height`, `--fc-filter-input-padding-x`, `--fc-filter-pill-bg`, `--fc-filter-pill-hover`, `--fc-filter-pill-color`, `--fc-filter-pill-border`, `--fc-filter-pill-radius`, `--fc-filter-pill-padding-x`, `--fc-filter-pill-padding-y`, `--fc-filter-pill-gap`, `--fc-filter-advanced-border`, `--fc-filter-advanced-color`, `--fc-filter-clear-color`, `--fc-filter-clear-hover`, `--fc-filter-preset-bg`, `--fc-filter-preset-hover`, `--fc-filter-preset-color`, `--fc-filter-skeleton-bg`

**Layer 2: form-dialog**

`--fc-form-gap`, `--fc-form-padding`, `--fc-form-max-height`, `--fc-form-footer-gap`, `--fc-form-footer-border`, `--fc-field-gap`, `--fc-field-label-gap`, `--fc-field-pending-color`, `--fc-label-color`, `--fc-label-size`, `--fc-label-weight`, `--fc-required-color`, `--fc-input-bg`, `--fc-input-border`, `--fc-input-color`, `--fc-input-radius`, `--fc-input-height`, `--fc-input-padding-x`, `--fc-input-font-size`, `--fc-input-focus-ring`, `--fc-input-disabled-bg`, `--fc-input-placeholder-color`, `--fc-error-color`, `--fc-error-size`, `--fc-help-color`, `--fc-help-size`, `--fc-array-item-bg`, `--fc-array-item-border`, `--fc-array-item-radius`, `--fc-array-item-padding`

**Layer 2: dialog**

`--fc-dialog-bg`, `--fc-dialog-border`, `--fc-dialog-radius`, `--fc-dialog-padding`, `--fc-dialog-gap`, `--fc-dialog-shadow`, `--fc-dialog-title-color`, `--fc-dialog-title-size`, `--fc-dialog-desc-color`, `--fc-dialog-footer-gap`, `--fc-dialog-width-sm`, `--fc-dialog-width-md`, `--fc-dialog-width-lg`, `--fc-dialog-width-xl`, `--fc-dialog-width-full`

**Layer 2: master-detail**

`--fc-md-gap`, `--fc-md-drawer-width`, `--fc-md-detail-min-width`, `--fc-md-panel-bg`, `--fc-md-divider`, `--fc-md-panel-padding`, `--fc-md-panel-radius`, `--fc-md-toolbar-gap`, `--fc-md-kv-label-color`, `--fc-md-kv-gap`, `--fc-md-shortcut-color`

**Layer 2: dashboard-grid + KPI**

`--fc-dashboard-bg`, `--fc-dashboard-gap`, `--fc-dashboard-toolbar-gap`, `--fc-kpi-gap`, `--fc-kpi-card-bg`, `--fc-kpi-card-border`, `--fc-kpi-card-radius`, `--fc-kpi-card-padding`, `--fc-kpi-card-shadow`, `--fc-kpi-label-color`, `--fc-kpi-label-size`, `--fc-kpi-value-color`, `--fc-kpi-value-size`, `--fc-kpi-trend-up-color`, `--fc-kpi-trend-down-color`, `--fc-kpi-trend-neutral-color`, `--fc-kpi-trend-size`, `--fc-kpi-sparkline-color`, `--fc-kpi-sparkline-width`, `--fc-kpi-sparkline-height`, `--fc-widget-bg`, `--fc-widget-border`, `--fc-widget-radius`, `--fc-widget-padding`, `--fc-widget-shadow`, `--fc-widget-header-color`, `--fc-widget-title-size`, `--fc-widget-min-height`, `--fc-widget-drag-bg`, `--fc-widget-drag-opacity`, `--fc-motion-duration`, `--fc-transition`

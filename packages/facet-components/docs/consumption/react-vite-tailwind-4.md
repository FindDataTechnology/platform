# Consuming facet-components in React + Vite + Tailwind 4

Tailwind 4 reads CSS variables natively, so the package and the app share one
palette instead of two.

## 1. Install

```bash
npm install @finddatatechnology/facet-components
```

React and React DOM are peers; the host already has them.

## 2. Import the variable sheet once

In `src/main.tsx` (or the root layout):

```ts
import "@finddatatechnology/facet-components/styles.css";
import "./index.css";
```

Order matters: the package first, the app second, so app-level overrides win.

## 3. Map Tailwind utilities onto the same variables

`src/index.css`:

```css
@import "tailwindcss";

@theme inline {
  --color-primary: var(--fc-color-primary);
  --color-surface: var(--fc-color-surface);
  --color-border: var(--fc-color-border);
  --color-text: var(--fc-color-text);
  --radius-card: var(--fc-radius-lg);
}
```

Now `bg-primary`, `border-border` and the package's `--fc-color-primary` are the
same value. Changing the variable retints both.

## 4. Theme from the app

```css
:root {
  --fc-color-primary: #7c3aed;
  --fc-color-primary-hover: #6d28d9;
  --fc-color-primary-soft: rgb(124 58 237 / 0.12);
  --fc-radius: 6px;
}
```

For a dense admin area, wrap it:

```tsx
<div data-fc-theme="compact">
  <DataTable … />
</div>
```

## 5. Use a component

```tsx
import { FilterBar, DataTable } from "@finddatatechnology/facet-components";

<DataTable
  filterBar={<FilterBar filters={filters} value={values} onChange={setValues} />}
  columns={columns}
  data={table.rows}
  rowKey={(row) => row.id}
  pagination={{ page: table.page, pageSize: table.pageSize, total: table.total, onPageChange: table.setPage }}
/>
```

## 6. Keep the bundle honest

Import subpaths for pages that need one component:

```ts
import { FormDialog } from "@finddatatechnology/facet-components/form-dialog";
```

Tailwind 4 does not tree-shake the package's inline styles (there are none), and
the variable sheet is ~6KB raw / ~2KB gzip. Check with `npm run build` and your
usual bundle report; the package's own budget is 5KB gzip per subpath.

## Pitfalls

- Do not copy `styles.css` into the app and edit it — override variables in app
  CSS, or the next package upgrade silently loses your edits.
- Tailwind's preflight resets `button`/`input`; the package already applies its
  own control reset, so no extra `@layer base` rules are needed.
- If you use `@tailwindcss/forms`, its input styles can beat the package's inline
  styles. Prefer not to apply the plugin to the package's controls, or map the
  plugin's tokens to `--fc-input-*`.

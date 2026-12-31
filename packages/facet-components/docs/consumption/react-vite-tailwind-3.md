# Consuming facet-components in React + Vite + Tailwind 3

Tailwind 3 has no native `@theme`, so the bridge is `theme.extend` pointing at
the package's variables.

## 1. Install

```bash
npm install @finddatatechnology/facet-components
```

## 2. Import the variable sheet

```ts
// src/main.tsx
import "@finddatatechnology/facet-components/styles.css";
import "./index.css";
```

## 3. Expose the variables as Tailwind tokens

`tailwind.config.js`:

```js
/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        primary: {
          DEFAULT: "var(--fc-color-primary)",
          hover: "var(--fc-color-primary-hover)",
          soft: "var(--fc-color-primary-soft)",
        },
        surface: "var(--fc-color-surface)",
        border: "var(--fc-color-border)",
        content: "var(--fc-color-text)",
      },
      borderRadius: {
        card: "var(--fc-radius-lg)",
      },
      fontFamily: {
        sans: ["var(--fc-font-sans)"],
        mono: ["var(--fc-font-mono)"],
      },
    },
  },
};
```

`bg-primary`, `text-content`, `border-border` and the package now read the same
custom properties.

## 4. Set the palette

```css
/* src/index.css */
@tailwind base;
@tailwind components;
@tailwind utilities;

:root {
  --fc-color-primary: #2563eb;
  --fc-color-primary-hover: #1d4ed8;
  --fc-color-primary-soft: rgb(37 99 235 / 0.12);
  --fc-radius: 8px;
}
```

Tailwind 3's `preflight` already normalises form controls; the package applies
its own reset as well, so do not add `@tailwindcss/forms` to the package's
dialogs/inputs unless you map its tokens to `--fc-input-*`.

## 5. Use a component

```tsx
import { MasterDetail } from "@finddatatechnology/facet-components";

<MasterDetail
  listConfig={{ columns, data: rows, loading }}
  rowKey={(row) => row.id}
  basePath="/services"
  detailContent={(row) => <ServiceDetail service={row} />}
  formFields={fields}
  onCreate={create}
  onUpdate={update}
  onDelete={remove}
/>
```

## 6. Subpaths and bundle

```ts
import { FilterBar } from "@finddatatechnology/facet-components/filter-bar";
```

Tailwind 3 scans only the host's source, so the package's inline styles are not
candidates for class generation — that is intentional: there are no utility
classes inside the package, only variables.

## Pitfalls

- `content` must include the host files that render package components, not the
  package itself.
- If your Tailwind config sets `corePlugins.preflight: false`, add a minimal
  reset for `button`/`input` — the package's components assume `box-sizing:
  border-box` and no default margins.
- Do not add a `.fc-*` override layer; change variables instead.

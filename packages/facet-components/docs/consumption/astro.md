# Consuming facet-components in Astro

Two modes. Most marketing pages only need the **variable sheet**; pages that need
a table or a dialog hydrate a React island.

## 1. Install

```bash
npm install @finddatatechnology/facet-components react react-dom
npx astro add react
```

## 2. Variables only (no JavaScript)

This is the cheapest integration and the one to default to for static pages:

```astro
---
// src/layouts/Marketing.astro
import "@finddatatechnology/facet-components/styles.css";
import "../styles/site.css";
---
<html lang="zh-CN" data-fc-theme="marketing">
  <head><slot name="head" /></head>
  <body><slot /></body>
</html>
```

```css
/* src/styles/site.css */
[data-fc-theme="marketing"] {
  --fc-color-primary: #0f766e;
  --fc-radius: 2px;
  --fc-font-sans: "Source Han Sans SC", system-ui, sans-serif;
}
```

Static markup can consume the variables directly, with no React on the page:

```astro
<section class="pricing" style="border: 1px solid var(--fc-color-border); border-radius: var(--fc-radius-lg)">
  <h2 style="color: var(--fc-color-text)">团队版</h2>
  <p style="color: var(--fc-color-text-muted)">按席位计费</p>
</section>
```

## 3. A hydrated island

```astro
---
import { DataTable } from "@finddatatechnology/facet-components";
const rows = await fetch(`${import.meta.env.PUBLIC_API}/api/models`).then((r) => r.json());
---
<DataTable
  client:load
  columns={[
    { key: "name", header: "模型" },
    { key: "context", header: "上下文", align: "right" },
  ]}
  data={rows}
  rowKey={(row) => row.id}
/>
```

`client:load` is right for interactive surfaces; `client:visible` for below-fold
tables. Rows fetched at build time should be passed as props, not refetched in the
island.

## 4. Verify the variables applied

The change's Astro check is: the page renders, and computed styles resolve the
package's variables. In a Playwright/`astro check` step:

```ts
const color = await page.$eval("section.pricing", (el) => getComputedStyle(el).borderTopColor);
expect(color).not.toBe("rgba(0, 0, 0, 0)"); // a variable resolved
```

## Pitfalls

- Astro scopes `<style>` blocks; variables set in a scoped block may not reach
  the package's portals (dialogs render into `body`). Set theme variables on
  `:root` or `[data-fc-theme]` in a **global** stylesheet.
- Portals escape island boundaries — a `FormDialog` rendered by an island still
  reads variables from `body`, so keep the theme attribute on `<body>` or `<html>`.
- Do not import the package's React entry from a `.astro` frontmatter block unless
  the page hydrates a component; it pulls React into the server render for nothing.

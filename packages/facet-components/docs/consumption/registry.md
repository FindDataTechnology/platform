# Installing components from the shadcn registry

`packages/facet-components/registry/` is a shadcn-compatible registry: one
`index.json` catalogue plus one `registry-item` JSON per component. Each item
inlines the source of every file it installs, so any static file server can host
it and `npx shadcn@latest add` works without a network dependency on this
package.

This page covers **vendoring** the components into an app's own tree. If you want
the published package instead (`npm install @finddatatechnology/facet-components`
and import from `dist`), see `react-vite-tailwind-4.md`.

## 1. Point `components.json` at the registry

Add a registry entry to your app's `components.json`:

```json
{
  "registries": {
    "@facet": "<origin>/registry/facet-components/{name}.json"
  }
}
```

- `<origin>` is any static host that serves `packages/facet-components/registry/`
  under `/registry/facet-components/`.
- `{name}` is substituted by the CLI with the item name (`data-table`,
  `facet-theme`, …).

## 2. Install the theme first, then a component

```bash
npx shadcn@latest add @facet/facet-theme
npx shadcn@latest add @facet/data-table
```

`facet-theme` writes `styles/facet-components.css` (every `--fc-*` variable
declared on `:root`). Import it once in the app root:

```ts
import "../styles/facet-components.css";
```

Every component item already lists `facet-theme` in `registryDependencies`, so
installing a component on its own still pulls the variables in.

## 3. What lands where

Files are placed under `components/facet/`, **keeping the `src/` layout**:

| registry item | files | target |
|---|---|---|
| `facet-theme` | `src/styles.css` | `styles/facet-components.css` |
| `facet-internal` | `src/internal/*.ts(x)` | `components/facet/internal/*` |
| `data-table` | `src/data-table/*.ts(x)` | `components/facet/data-table/*` |
| `master-detail` | `src/master-detail/*` | `components/facet/master-detail/*` |
| `form-dialog` | `src/form-dialog/*` | `components/facet/form-dialog/*` |
| `filter-bar` | `src/filter-bar/*` | `components/facet/filter-bar/*` |
| `dashboard-grid` | `src/dashboard-grid/*` | `components/facet/dashboard-grid/*` |
| `ui-states` | `src/ui-states/*` | `components/facet/ui-states/*` |
| `data-hooks` | `src/data-hooks/*` | `components/facet/data-hooks/*` |
| `tanstack-query-adapter` | `src/adapters/tanstack-query.ts` | `components/facet/adapters/tanstack-query.ts` |

Keeping the relative structure matters: component sources import each other as
`../internal/types`, `../data-hooks/index`. A flat layout would leave those
imports pointing at nothing after vendoring, and the app would fail to compile
after a "successful" install.

Then import from the vendored path:

```tsx
import { DataTable } from "@/components/facet/data-table";
```

`dashboard-grid` also contains `KPIRow` — the two are exported from the same
entry point, so one item covers both (`capabilityIds: ["dashboard-grid", "kpi-row"]`).

## 4. Dependencies

`dependencies[]` is derived from the source imports at build time, not hand
written. Today every item is `[]`: `react` / `react-dom` are treated as
host-provided. When a component starts importing another runtime package (for
example `@base-ui/react`), rebuilding the registry puts that name into the
item's `dependencies` and the CLI installs it for the consumer.

`registryDependencies[]` is derived the same way from cross-directory imports —
e.g. `data-table` depends on `facet-internal` (its internals), `ui-states`
(empty/error/menu surfaces) and `data-hooks` (server pagination).

## 5. Regenerating and verifying

The registry is a **derived artifact**. After touching `src/` or `schemas/`:

```bash
node packages/facet-components/scripts/build-registry.mjs
node scripts/check-registry.mjs
```

`build-registry.mjs` exits 1 **without writing** when a `Layer 2:` section in
`src/styles.css` has no entry in its `SECTION_OWNERS` table: an unowned section
means that block's variables would be dropped from every item's `cssVars`.
Declare the owner first, then rebuild.

`check-registry.mjs` exits non-zero and names the item when:

- an item is missing `name` / `type` / `files` / `dependencies` / `cssVars`, or
  `files` is empty;
- a `files[].path` does not exist, or its inlined `content` no longer matches
  the file on disk;
- `files[].target` does not preserve the `src/` layout (install would break);
- `registryDependencies` names an item that is not in `index.json`;
- a component in `schemas/capability-index.json` has no item covering it;
- `src/styles.css` has a `Layer 2:` section with no owner in `SECTION_OWNERS`
  (`section-unowned`) — its `--fc-*` variables would silently never reach any
  item's `cssVars`, so the build refuses to write the registry until the owner
  is declared;
- `SECTION_OWNERS` still names a section that no longer exists in
  `src/styles.css` (`section-owner-stale`) — a rename left the table behind;
- `registry/` is stale relative to a fresh build, or holds an orphan JSON.

Exit codes: `0` green, `1` violations or drift, `2` registry not built yet.
The gate's own negative cases run with `node --test scripts/check-registry.mjs`.

## 6. Versioning

Both `index.json` and each item carry the package `version`. Item names are a
public contract: renaming an item breaks every `components.json` entry and every
`@facet/<name>` reference downstream, so treat names as frozen once published.

## 7. Known limits

- Items carry **source** (TypeScript), not the built `dist`. Consumers who want
  the compiled bundle should use npm instead of the registry.
- `cssVars` is emitted under `light` only: the current stylesheet has a single
  `:root` palette. A `dark` group will be added when the shared token package
  ships paired `light-dark()` values.
- The gate's negative cases live inside `check-registry.mjs` itself (`--self-test`),
  but the unit lane (`scripts/unit-shard.mjs`) only collects `test-*.mjs` /
  `*.test.mjs`, so `node --test scripts/check-registry.mjs` is not yet run by CI.
  Onboarding it needs a `scripts/test-registry.mjs` shim or a `ci.yml` gates step.

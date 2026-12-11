# Design

## Context

See proposal.md — **Why**: 29 hand-written loading states, 127 raw fetch calls in paas/web alone; three services (paas/web, fd-mcp-registry, fd-wanxing) each rewriting the same CRUD patterns; chat-kit proved the "shared npm package + CSS variables + peer React only" model works across React 18/19, Tailwind 3/4, and Astro.

Current constraints:
- paas/web: React 19, Tailwind 4, Vite, ~44 pages with data fetching
- fd-mcp-registry/frontend: React 18, Tailwind 3, Vite (only service on Tailwind 3)
- fd-wanxing/wanxing-web: React 19, Tailwind 4, Vite
- 5 Astro marketing sites (no React components needed, CSS variables only)
- Existing primitives: shadcn/ui style components in paas/web/src/components/ui/ (Button, Card, Dialog, Table, etc.)
- Existing spec contracts: `web-design-primitives` (CSS variable theming, no fork), `web-shell-kit` (source sync, sentinel gates)

## Goals / Non-Goals

**Goals:**
- One npm package (`@finddatatechnology/facet-components`) provides 6 paradigm components + 3 data hooks + agent contracts
- Zero runtime dependencies (only peer `react`/`react-dom` ≥18)
- CSS variable theming — each service injects its own look via root variables
- Agent-readable: every component has JSON Schema + markdown guide for AI consumption
- Real migration: paas/web, fd-mcp-registry, fd-wanxing each rewrite one real page using the package
- Publish automation: `v*` tag → GitHub Actions → npm public
- Sentinel gates: each consuming service has "paradigm sentinel" rendering all 6 components

**Non-Goals:**
- Replace shadcn/ui primitives — facet-components **composes** them (or equivalent headless patterns)
- Introduce TanStack Query / React Query — hooks are zero-dep; TanStack adapter can be added later as optional
- Support Vue/Svelte/Solid — React only for v1
- Full design system (colors, typography scale) — only CSS variable contracts, each service owns its design tokens
- Astro interactive islands — CSS variables only for marketing sites

## Decisions

### D1: Package structure — monorepo-style single package vs multiple packages

**Decision**: Single npm package `@finddatatechnology/facet-components` with subpath exports (`/data-table`, `/master-detail`, `/form-dialog`, `/filter-bar`, `/dashboard-grid`, `/ui-states`, `/data-hooks`, `/schemas`, `/styles.css`).

**Rationale**: chat-kit and facet-tide use single-package model; simpler versioning (one semver), one install, one lockfile entry. Subpath exports enable tree-shaking so services only bundle what they use.

**Alternatives**: Multiple packages (`@finddatatechnology/facet-data-table`, etc.) — rejected: version drift risk, 7× publish overhead, agents must discover multiple packages.

### D2: Zero runtime dependencies — how to achieve table virtualization, date parsing, etc.

**Decision**: Implement virtualization with a minimal `useVirtualizer` hook (~80 lines, no deps) using `IntersectionObserver` + manual height measurement. Date parsing/formatting via `Intl.DateTimeFormat` (built-in). No external libraries.

**Rationale**: Zero-dep guarantee is a hard contract (`verify-zero-deps.mjs` in CI). Virtualization only needed for DataTable; a tiny custom impl beats importing `@tanstack/react-virtual` (15KB gzipped). `Intl` covers all locale needs.

**Alternatives**: Allow `@tanstack/react-virtual` as optional peer dep — rejected: breaks zero-dep contract, adds version matrix complexity.

### D3: CSS variable theming — semantic vs component-scoped

**Decision**: Two-layer variable system:
- **Semantic layer** (shared across all components): `--fc-color-primary`, `--fc-color-destructive`, `--fc-radius`, `--fc-spacing`, `--fc-font-sans`, `--fc-shadow`, `--fc-transition`
- **Component-scoped layer** (prefixed per component): `--fc-table-header-bg`, `--fc-form-input-border`, `--fc-kpi-card-bg`, `--fc-filter-pill-bg`, etc.

Services define semantic layer once; component-scoped layer has sensible defaults falling back to semantic.

**Rationale**: Matches chat-kit pattern (`--fd-chat-*` variables). Semantic layer = "brand tokens"; component layer = "component defaults". Services override either layer.

**Alternatives**: Only semantic layer — rejected: too coarse, forces services to override many variables for one component. Only component layer — rejected: no consistency, services must define 50+ variables.

### D4: Component composition — compose shadcn/ui vs reimplement headless

**Decision**: **Do not depend on shadcn/ui**. Reimplement headless patterns using Radix UI primitives (already in paas/web deps) or pure React + ARIA. Export unstyled components; styles.css provides only CSS variable defaults.

**Rationale**: shadcn/ui is "copy-paste" not a dependency; its components assume Tailwind classes. facet-components must work with Tailwind 3, Tailwind 4, and no Tailwind (Astro). Headless + CSS variables = universal.

**Alternatives**: Peer depend on `@radix-ui/react-*` — rejected: adds 10+ peer deps, version matrix. Use shadcn/ui as git submodule — rejected: not a real dependency, breaks npm install.

### D5: Data hooks — custom vs TanStack Query adapter

**Decision**: Ship custom `useResource`/`useServerTable`/`useFilterSync` (zero deps, ~3KB gzipped). Provide **optional** TanStack Query adapter in `/adapters/tanstack-query` that wraps the same API, so services already on TanStack can migrate incrementally.

**Rationale**: Zero-dep is the default; TanStack is opt-in. Adapter pattern keeps core pure while supporting existing investment.

**Alternatives**: Require TanStack Query — rejected: fd-mcp-registry on React 18 may not have it; adds 13KB. No adapter — rejected: forces rewrite for TanStack users.

### D6: Agent contracts — JSON Schema + Markdown guides vs TypeScript only

**Decision**: Both. JSON Schema 2020-12 for machine validation/generation; Markdown guides for human/AI understanding. `capability-index.json` for discovery. Schemas versioned with package.

**Rationale**: Agents (Claude, Cursor, tide workers) can parse JSON Schema for validation and TypeScript for types, but need Markdown for "when to use / when not to use / hard constraints". Dual format serves both.

**Alternatives**: Only TypeScript types — rejected: no "when not to use", no examples, no constraints. Only JSON Schema — rejected: no narrative guidance.

### D7: Form validation — Zod-first vs schema-agnostic

**Decision**: Components accept **Zod schemas as first-class** (infer types, generate defaults, validate), but also support JSON Schema via `zod-to-json-schema` at build time for agent contracts. Runtime validation uses Zod if provided, else falls back to HTML5 validation.

**Rationale**: Zod is de facto standard in TypeScript/React ecosystem; paas/web already uses it. JSON Schema export satisfies agent contract requirement without runtime cost.

**Alternatives**: Only JSON Schema runtime — rejected: verbose, poor DX, no type inference. Only Zod — rejected: agents can't easily consume Zod schemas.

### D8: Build tooling — Vite library mode vs tsup vs rollup

**Decision**: Vite library mode (`vite build --mode lib`) — already used by chat-kit and facet-tide; consistent with paas/web's Vite setup; handles ESM + types + CSS + asset copying in one config.

**Rationale**: Proven in two sibling packages; single config maintains; Vite 6 supports library mode well.

**Alternatives**: tsup — rejected: another tool to maintain. rollup — rejected: more config.

### D9: Testing — Vitest + React Testing Library + Playwright

**Decision**: Unit/integration: Vitest + RTL (jsdom). E2E: Playwright against a test app that consumes the package (like chat-kit's test setup). Sentinel pages in each service double as integration tests.

**Rationale**: Consistent with paas/web (Vitest + RTL + Playwright). Sentinel pages = real usage = best integration test.

**Alternatives**: Jest — rejected: paas/web uses Vitest. Cypress — rejected: paas/web uses Playwright.

### D10: Versioning and release — conventional commits + changesets vs manual

**Decision**: Changesets (`@changesets/cli`) — used by facet-tide; auto-generates CHANGELOG, handles version bump, publishes to npm on tag. Conventional commits enforced by commitlint.

**Rationale**: Proven in facet-tide; multi-package ready if we ever split; GitHub Actions integration straightforward.

**Alternatives**: Manual version bump + changelog — rejected: error-prone, inconsistent. Standard-version — rejected: less flexible for multi-package future.

## Risks / Trade-offs

| Risk | Mitigation |
|------|------------|
| **Zero-dep virtualization insufficient for 10k+ rows** | Start with simple implementation; if real sentinel page hits perf wall, add `@tanstack/react-virtual` as **optional** peer dep behind feature flag |
| **CSS variable theming too verbose for new services** | Provide `@finddatatechnology/facet-components/presets` with 3 ready themes (default, compact, dense) as CSS files services can `@import` |
| **Agent contracts drift from implementation** | CI step: generate schemas from TypeScript types (`ts-json-schema-generator`); compare with committed schemas; fail on diff |
| **Tailwind 3 vs 4 compatibility** | Test sentinel in fd-mcp-registry (Tailwind 3) AND paas/web (Tailwind 4); CSS variables bypass Tailwind entirely |
| **Breaking schema change slips to patch** | `scripts/verify-schema-version.mjs` in publish pipeline: compares `capability-index.json` versions; major bump required if any schema `required` field removed or type changed |
| **Services don't adopt (not-invented-here)** | Mandate: v1 completion = 3 real page migrations (one per service). No adoption = change incomplete. |
| **Bundle size grows** | `scripts/bundle-budget.mjs` enforces: total gzipped < 15KB, each subpath < 5KB. CI fails on exceed. |

## Migration Plan

1. **Package scaffolding** (Week 1): Create `paas/packages/facet-components/` with Vite lib config, TypeScript, Vitest, Changesets, CSS variable structure, CI workflow.
2. **Core primitives** (Week 1-2): Build `EmptyState`, `LoadingState`, `ErrorState`, `ConfirmDialog`, `ActionMenu`, `BulkActionBar` — foundation for all others.
3. **Data hooks** (Week 2): `useResource`, `useServerTable`, `useFilterSync` with full test coverage.
4. **Paradigm components** (Week 2-4):
   - `DataTable` (most complex — virtualization, column def, actions, states)
   - `FilterBar` (URL sync, debounce, presets)
   - `FormDialog` (Zod, conditional fields, arrays)
   - `MasterDetail` (composes DataTable + FormDialog + URL sync)
   - `KPIRow` + `DashboardGrid` (widgets, sparklines)
5. **Agent contracts** (Week 3): JSON Schemas, Markdown guides, capability index, skill.
6. **Schemas & verification** (Week 3): `ts-json-schema-generator` pipeline, bundle budget, zero-dep verify.
7. **Sentinel pages** (Week 4): Add sentinel page to paas/web, fd-mcp-registry, fd-wanxing rendering all 6 components.
8. **Real migrations** (Week 4-5):
   - paas/web: Migrate **ResourcesPage** (密钥/模型/技能列表) → DataTable + MasterDetail + FormDialog
   - fd-mcp-registry: Migrate **市场后台列表页** → MasterDetail
   - fd-wanxing: Migrate **服务目录页** → DataTable + FilterBar + DashboardGrid
9. **Publish v1.0.0** (Week 5): Tag `v1.0.0`, GitHub Actions publishes to npm, update three services' `package.json`.
10. **Documentation & skill** (Week 5): Consumption guides, facet-components skill, CHANGELOG.

## Open Questions

1. **Icon system**: Use `lucide-react` (already in paas/web) as peer dep? Or ship minimal SVG icon set? → Lean toward peer `lucide-react` (widely used, tree-shakable).
2. **Date picker in FilterBar**: Native `<input type="date">` only? Or need calendar popover? → v1: native only; calendar popover as follow-up if sentinel demands.
3. **Internationalization**: Components use English/Chinese labels via props (per `web-design-primitives`); no built-in i18n. Services pass localized strings. Confirm acceptable?
4. **Storybook**: Add Storybook for component development? → Not in v1 scope; sentinel pages serve as living docs. Defer.
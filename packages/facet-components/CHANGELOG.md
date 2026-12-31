# Changelog

All notable changes to `@finddatatechnology/facet-components` are documented
here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Semantic Versioning](https://semver.org/).

## [1.1.1] — 2026-12-25

### Fixed

- **Runtime version header/constant** — `src/index.ts` now reports `1.1.1`
  (previously stale `1.0.0`), matching `package.json`. Contract metadata,
  schemas, guides, registry, `llms.txt` and `SKILL.md` are synchronized to
  `1.1.1`; no component API or contract shape changed.

## [1.1.0] — 2026-12-25

### Changed

- **Base UI primitives** — Dialog, Menu, Select, Combobox and Tooltip now come from
  `@base-ui/react`; the hand-written focus trap is gone. `@base-ui/react` is the
  single runtime dependency (peer: react/react-dom).
- **Shared design tokens** — `styles.css` and `chat-kit` read the shared
  semantic tokens; no literal colours remain in either package. `web` bridges its
  `@theme` palette onto the semantic names.
- **Agent contracts at 1.1.0** — capability index, schemas, guides and
  `skills/facet-components/SKILL.md` all carry `1.1.0`; `verify-schema-version`
  and `contracts` fail on any mismatch.

### Added

- **Registry, presets and llms.txt ship in the tarball** — `files[]` now includes
  `registry/`, `presets/` and `llms.txt` alongside `dist/`, `schemas/`,
  `docs/` and `skills/`; `scripts/check-publish-manifest.mjs` verifies the
  `npm pack --dry-run` listing before a release.
- **Visual gate** — Playwright baselines for all 12 components (six paradigms +
  six state primitives) with a zero-console-error assertion.
- **Adoption inventory** — `docs/component-library-adoption.json` lists 18
  internal systems (13 React + 5 Astro) with adoption status.

## [1.0.0] — 2026-12-10

### Added

- **DataTable** — real `<table role="grid">`, sticky header, sortable columns,
  controlled selection with indeterminate header, row and bulk actions, fixed-row
  virtualisation (`visibleWindow`), pagination footer, loading/empty/error states.
- **MasterDetail** — list + detail side by side above a breakpoint, drawer below;
  deep links (`/keys/key-123` or `?id=`), `popstate` sync, create/edit/delete
  through FormDialog + ConfirmDialog, `N`/`E`/`Delete`/`Escape` shortcuts.
- **FormDialog** — 8 field types including repeatable arrays, declarative
  validation, `visibleWhen`, debounced async validation with stale-response
  protection, Zod-compatible `safeParse` bridge, pending and server-error states.
- **FilterBar** — text / select / multi-select / date-range / number-range /
  boolean controls, removable pills, collapsible advanced section persisted in
  localStorage, URL sync with text debounced and picks immediate.
- **KPIRow + DashboardGrid** — metric cards with trend and inline sparkline;
  responsive 1/2/3/4-column grid, declarative spans, per-widget refresh interval,
  drag reorder persisted by id, period selector (今天/本周/本月/自定义) with URL sync.
- **UI states** — EmptyState, LoadingState (5 skeleton types), ErrorState,
  ConfirmDialog, ActionMenu (keyboard + inline confirm), BulkActionBar.
- **Data hooks** — `useResource` (30s SWR, request dedupe, 1s/2s/4s retry,
  optimistic CRUD), `useServerTable` (page/sort/filter state + URL),
  `useFilterSync`, `useDebounced`; injectable clock/sleep/fetch for tests.
- **TanStack adapter** — opt-in bindings that give a TanStack host `useResource`'s
  exact API without adding a dependency.
- **Agent contracts** — 7 JSON Schemas (2020-12) with shared `definitions.json`,
  `capability-index.json` (9 entries), 7 per-component guides with a
  `capabilities` block, and `.claude/skills/facet-components/SKILL.md`.
- **Theming** — one selector-free `styles.css` with a semantic layer and
  component-scoped layer; reduced motion expressed as variables.
- **CI guards** — `verify-zero-deps`, `verify-schema-version` (examples,
  versions, guide sections, breaking-change baseline), `bundle-budget`
  (15KB total / 5KB per subpath gzip).

### Notes

- Peer dependencies: `react >=18`, `react-dom >=18`. No runtime dependencies.
- Icons are 14 inline SVGs; no icon package.
- Dates use `Intl`/native inputs; no date library.
- No built-in i18n: hosts pass copy.

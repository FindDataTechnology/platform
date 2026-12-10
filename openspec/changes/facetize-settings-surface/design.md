# Design

## Decisions

**D1 migration order by fat and risk, not by group order.** Five sections carry the bulk of the hand-written paradigm code, and each maps to a kit component naturally. The per-section conclusions — kit parts, exact props, and the props the kit does **not** have — live in `notes/section-kit-map.md` (task 1.1); the "gap" column below points at that file's G-numbers:

| Section file | Lines | Kit shape | Props gap |
|---|---|---|---|
| ConnectorBindingsView | 602 | MasterDetail + DataTable + States | G3 (no row grouping), G4 (controls in `render`, not row actions), G8 (no detail pane today) |
| StorageSection | 597 | KPIRow + DashboardGrid + States | G5 (ConfirmDialog prop delta), G9 (single load vs per-widget state) |
| SearchServiceCard (inside Connections) | 415 | FormDialog + States | G1 (no password field — blocks kit-only secret entry), G2 (inline form), G10 (stored-secret semantics) |
| MandateSection | 343 | DataTable + FormDialog | G2 (matrix is an inline form), G4 (toggles in `render`) |
| CredentialDoors | 314 | States only (pure navigation over existing cards, per settings-connect-center) | G6 (`retryLabel` → `labels.retry`) |
| RolesSection | 187 | DataTable + ConfirmDialog | G4 (selects in `render`) |
| DelegationSection | 250 | FormDialog | G2 (whole-section form, not a dialog) |
| LayoutSection | 304 | DataTable + Multi-select patterns | G4, G7 (no toggle-group primitive) |
| DevicesSection | 301 | States + FormDialog patterns | out of this change's task list |

Wave order: Wave 1 = Storage, Roles (self-contained, low risk); Wave 2 = ConnectorBindingsView, SearchServiceCard; Wave 3 = Mandate, Delegation, Layout. CredentialDoors gets States-only swap in Wave 1. Each wave = one PR; previous waves stay shippable. G1 and G2 are cross-cutting: a wave that cannot meet them without changing behavior records the exception in `notes/section-kit-map.md` instead of inventing a new interaction.

**D2 the kit is consumed from its current distribution form.** `web/package.json` carries **no** dependency on `@finddatatechnology/facet-components`: a `file:` install would shadow the source-window shim with an untyped JS module and silently degrade every prop to `any`, so commit 5878594 removed it. The bridge is the vite alias plus `web/src/facet-components.d.ts` (the shim is the only type surface tsc sees); there is no tsconfig `paths` entry for the package. This change does NOT depend on the npm publish (that change's 12.1); if the publish lands first, the bridge teardown (12.5) happens there, not here. This change only adds consumption, and it must not re-add the `file:` dependency.

**D3 states-kit does not get deleted.** 34 consumers remain outside settings. The requirement only forbids new consumers inside the settings subtree; deletion of states-kit is its own future change once kit adoption spreads, out of scope.

**D4 connection cards keep their fill surfaces.** CredentialDoors' header comment records the settings-connect-center 4.4 conclusion: the old cards are the only place a user can mint/paste/disconnect, so the overview block stays pure navigation. The migration must not "clean up" by merging the cards into the overview.

**D5 spec drift is corrected in this change, not re-litigated.** The `settings-surface` spec's "ten sections" predates `mandate`, `mandate-intake`, `storage`. The surface registry (`packages/core/src/lib/surfaces.ts`) already has 13 and `scripts/test-layout-registry-agreement.mjs` enforces registry↔definitions agreement, so the spec was the only stale artifact. Codifying 13 is bookkeeping, not a new decision.

## Risks

- **states-kit vs kit states semantic overlap** — resolved for the four states settings renders: kit `LoadingState` (table/card/list/chart/full), `EmptyState`, `ErrorState` (with `labels.retry`), `ConfirmDialog` (destructive variant, pending owned) cover them; the only prop delta is `ui/confirm-dialog`'s `onOpenChange`/`variant:"danger"`/`closeOnConfirm` (G5) and states-kit's `retryLabel` (G6). See `notes/section-kit-map.md`.
- **i18n parity** — kit components own no copy; every string must keep coming from the existing keys. `scripts/check-locales.js` is the gate. Because section labels resolve through `t(section.labelKey)` (a dynamic key the literal scan cannot see), `scripts/test-layout-registry-agreement.mjs` now asserts every section `labelKey` exists in every web locale. Baseline: `check-locales` green.
- **Biome + typecheck for the kit** — `web/src/facet-components.d.ts` is the source-window shim; it now mirrors v1.0.0's public props (task 1.2). A kit prop the shim lacks fails `npm --prefix web run typecheck`; extend the shim first and record it in the map. Do not add a `file:` dependency (D2).
- **Kit gaps that block a by-the-book swap** — password fields (G1) and inline forms (G2) have no kit primitive; a wave must either extend `facet-components` (its own change) or record the exception and keep the existing control, never silently change behavior.

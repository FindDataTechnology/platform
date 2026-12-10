# Design

## Decisions

**D1 migration order by fat and risk, not by group order.** Five sections carry the bulk of the hand-written paradigm code, and each maps to a kit component naturally:

| Section file | Lines | Kit shape |
|---|---|---|
| ConnectorBindingsView | 602 | MasterDetail + DataTable + States |
| StorageSection | 597 | KPIRow + DashboardGrid + States |
| SearchServiceCard (inside Connections) | 415 | FormDialog + States |
| MandateSection | 343 | DataTable + FormDialog |
| CredentialDoors | 314 | States only (pure navigation over existing cards, per settings-connect-center) |
| RolesSection | 187 | DataTable + ConfirmDialog |
| DelegationSection | 250 | FormDialog |
| LayoutSection | 304 | DataTable + Multi-select patterns |
| DevicesSection | 301 | States + FormDialog patterns |

Wave order: Wave 1 = Storage, Roles (self-contained, low risk); Wave 2 = ConnectorBindingsView, SearchServiceCard; Wave 3 = Mandate, Delegation, Layout. CredentialDoors gets States-only swap in Wave 1. Each wave = one PR; previous waves stay shippable.

**D2 the kit is consumed from its current distribution form.** Today `web/package.json` carries `"@finddatatechnology/facet-components": "file:../packages/facet-components"` plus a vite alias + tsconfig path temporary bridge (see `facet-components` 12.x). This change does NOT depend on the npm publish (that change's 12.1); if the publish lands first, the bridge teardown (12.5) happens there, not here. This change only adds consumption.

**D3 states-kit does not get deleted.** 34 consumers remain outside settings. The requirement only forbids new consumers inside the settings subtree; deletion of states-kit is its own future change once kit adoption spreads, out of scope.

**D4 connection cards keep their fill surfaces.** CredentialDoors' header comment records the settings-connect-center 4.4 conclusion: the old cards are the only place a user can mint/paste/disconnect, so the overview block stays pure navigation. The migration must not "clean up" by merging the cards into the overview.

**D5 spec drift is corrected in this change, not re-litigated.** The `settings-surface` spec's "ten sections" predates `mandate`, `mandate-intake`, `storage`. The surface registry (`packages/core/src/lib/surfaces.ts`) already has 13 and `scripts/test-layout-registry-agreement.mjs` enforces registry↔definitions agreement, so the spec was the only stale artifact. Codifying 13 is bookkeeping, not a new decision.

## Risks

- **states-kit vs kit states semantic overlap** — verify that kit `LoadingState`/`EmptyState`/`ErrorState`/`ConfirmDialog` cover the four states the settings currently render, per `facet-components` `docs/for-agents/ui-states.md`.
- **i18n parity** — kit components own no copy; every string must keep coming from the existing keys. `scripts/check-locales.js` is the gate.
- **Biome + typecheck for the kit** — `web/src/facet-components.d.ts` is the source-window shim; if the kit adds a prop the shim lacks, `npm --prefix web run typecheck` fails. Keep the shim in sync.

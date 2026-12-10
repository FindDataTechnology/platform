# Section → kit map (tasks 1.1 / 1.2 / 1.3)

Produced 2026-12-11 on baseline `dac92b7b1` (branch `tide/settings-a`).
Sources read: `packages/facet-components/docs/for-agents/{ui-states,data-table,master-detail,form-dialog,dashboard-grid,filter-bar}.md`
and the v1.0.0 implementation under `packages/facet-components/src/` (the docs and the
code agree; where they differ the code wins). The web type surface is the shim
`web/src/facet-components.d.ts`, not a `node_modules` copy (commit 5878594).

One line per section: which kit parts it takes, which props those parts need, and
what the kit does **not** have today. A "gap" is not a reason to change behavior:
per D4 / the spec delta, slugs, deep links, REST contracts and connect-card fill
flows stay as they are.

## Migration matrix

| Section (file:lines) | Hand-written paradigm code today | Kit parts | Props the section will use | Gaps / decisions |
|---|---|---|---|---|
| **StorageSection** (`StorageSection.tsx:1-597`) | loading spinner (`:303-309`), named error + retry (`:311-323`), usage list, policy editors, backup/restore lists, delete-style confirm (`:582-593`) | `KPIRow`, `DashboardGrid`, `LoadingState`, `ErrorState`, `ConfirmDialog` | `KPIRow.metrics[{label,value,suffix,hint}]`; `DashboardGrid.widgets[{id,title,component,colSpan,loading,error,empty}]`; `ConfirmDialog{open,title,description,confirmLabel,cancelLabel,variant:"destructive",onConfirm,onCancel}` | **G5** `ui/confirm-dialog` takes `onOpenChange`/`variant:"danger"`/`closeOnConfirm`; the kit takes `onCancel`/`variant:"destructive"` and owns pending. Remap, do not re-implement. **G9** the section loads summary+retention+backups in one `Promise.all`; `DashboardGrid` wraps each widget's own loading/error, so using it per-block means splitting the fetch (changes request count/timing). Prefer one `LoadingState`/`ErrorState` for the section + `KPIRow` for usage; give `DashboardGrid` only blocks that already load independently. |
| **RolesSection** (`RolesSection.tsx:1-187`) | loading/empty/error lines (`:101-113`), row list with primary `<select>`, secondary toggle pills, admin toggle (`:133-178`) | `DataTable`, `ConfirmDialog` (only if a confirm is added) | `DataTable.columns[{key,header,render}]`, `data`, `rowKey`, `loading`, `error`, `emptyState`; cells rendered by `render(row)` hold the existing controls | **G4** `rowActions` cannot host a `<select>`; the role controls must live in `render` columns (allowed) or the row menu only gets button actions. Today every change saves immediately; the task's "确认对话框" must not invent a confirm for reversible changes — if a confirm is introduced (e.g. revoking admin), it must be the kit `ConfirmDialog`. |
| **CredentialDoors** (`CredentialDoors.tsx:1-314`) | `Skeleton` + `ErrorState` from `states-kit` (`:37`, `:220-226`), three door blocks of pure navigation rows | `LoadingState`, `ErrorState` **only** | `LoadingState{type:"list"|"card",rows}`; `ErrorState{message,onRetry,labels:{retry}}` | **G6** states-kit's `retryLabel` maps to the kit's `labels.retry`. This section stays a **pure navigation block**: `DoorRow` keeps its `?panel=` anchors and the old connect cards remain the only mint/paste/disconnect surface (settings-connect-center 4.4 / D4). No `EmptyState` is added — "no doors" is not a state this payload produces. |
| **ConnectorBindingsView** (`ConnectorBindingsView.tsx:1-602`) | flat `<ul>` of packs → binding rows (`:488-574`), state pills, per-row connect action, `RoleChooser` `<select>` (`:226-250`), declaration copy, hint lines (`:576-600`) | `DataTable` (one per pack) + `ErrorState`; `MasterDetail` only if a detail pane is justified | `DataTable.columns` incl. a `render` cell for the chooser; `rowActions` for connect/reconnect; `emptyState`; `error` | **G3** `DataTable` has no row grouping; keep one table per pack (pack heading above each) so the rendered information stays identical. **G4** the chooser is a control, not an ActionItem → `render` column. **G8** there is no detail drawer today; adding `MasterDetail`'s pane would be a UX change, so use a plain `DataTable` unless the row gains content that does not fit. **Gap** the row's `data-*` attributes (`data-binding-key/-provider/-role/-state/-optional/-granted`) are relied on by tests; `DataTable` rows do not forward arbitrary data attributes — keep them on the rendered label cell or accept the test update in the component slice (must be called out there). |
| **SearchServiceCard** (`SearchServiceCard.tsx:1-415`) | two inline forms with `type="password"` inputs (`:130-132`, `:267-287`), save/test/clear buttons, status lines, admin pool panel (`:355-378`) | `FormDialog` + `States` (task 3.2) | `FormDialog.fields[{key,label,type,placeholder,help,required}]`, `initialValues`, `onSubmit`, `submitError`, `testId`; `ErrorState`/`LoadingState` for the async zones | **G1 hard gap**: `FieldType` has no `"password"` (only text/textarea/select/number/date/boolean/file/array), so a secret typed into a kit text field would be shown in clear text — it would violate "密钥永不回显". Either the kit grows `type:"password"` (facet-components change) or the two secret inputs stay host-rendered while the dialog shell/validation comes from the kit. **G10** the save semantics are "blank = keep stored value"; the kit has no stored-secret pattern, so `initialValues` must never carry the secret and `help` must state the keep-on-blank rule. **G2**: these are persistent inline forms, not create/edit dialogs; turning them into modals changes the interaction. Decide before Wave 2. |
| **MandateSection** (`MandateSection.tsx:1-343`) | loading/error lines (`:160-163`), per-domain editor grid (mode/quota/expiry/revoke + scope toggles, `:168-282`), ledger list with revoke (`:297-330`) | `DataTable` for the ledger (+ optionally the domain matrix), `ConfirmDialog` for revoke, `ErrorState` | `DataTable.columns[{key,header,render}]`, `rowActions[{label,variant,confirm,onClick}]`; `ConfirmDialog` for revoke | **G2** the authority matrix is a persistent inline form, not a record dialog; `FormDialog` would change the interaction. Model it as a `DataTable<Domain>` whose `render` cells hold the existing selects/inputs, keeping the single Save. **G4** scope toggles are controls → `render` cells. The revoke action is destructive and already confirm-worthy → kit `ConfirmDialog` / `ActionItem.confirm`. |
| **DelegationSection** (`DelegationSection.tsx:1-250`) | single inline policy form: enabled checkbox, per-category route selects + unlock checkboxes, revoke window, severity/budget/digest/model, save (`:81-243`) | `FormDialog` (task 4.2) + `States` | `FormDialog.fields` (select/number/text/boolean), `onSubmit`, `submitError` | **G2** this is a whole-section form; a modal `FormDialog` is not the same surface (users compare categories in place). Either the kit grows an inline form shell (facet-components change) or this section keeps its inputs and migrates only loading/error + any confirm. Must preserve the server-side normalization gate on `PUT /api/fleets/delegation-policy` — the form must submit the same payload shape. |
| **LayoutSection** (`LayoutSection.tsx:1-304`) | loading spinner (`:107-113`), error line, default/role preset selects, landing selects, hidden-surface toggle chips (`:116-289`) | `DataTable` for the two per-role rows, `LoadingState`/`ErrorState` | `DataTable.columns[{key,header,render}]`; `LoadingState{type:"full"|"card"}`; `ErrorState{message,onRetry}` | **G7** there is no multi-select / toggle-group primitive; `FilterBar`'s multi-select is filter chrome that writes the URL, so the hidden-surface chips stay host-rendered. **G4** per-role selects are controls → `render` cells. Save-on-change semantics (`PATCH` per edit) stay. |
| **DevicesSection** (`DevicesSection.tsx:1-301`) | not in this change's task list (pairing owns the tabs); listed in D1 only | — | — | Out of scope for this change; touch only if the Wave 3 slice explicitly includes it. |

## Cross-cutting gaps (summary)

- **G1 password field** — blocks any kit-only secret entry (SearchServiceCard). Needs a
  `FieldType: "password"` in `facet-components` (its own change), not a shim-only fix.
- **G2 inline vs modal forms** — the kit has `FormDialog` (modal) only. Sections whose
  *page* is the form (Delegation, Mandate matrix, Storage policy) cannot move to it
  without changing the interaction; the spec's "forms render through the kit" needs an
  inline-form answer or an explicit, recorded exception.
- **G3 no row grouping** in `DataTable` (ConnectorBindingsView packs).
- **G4 no arbitrary controls in `rowActions`** — controls go in `render` columns.
- **G5 ConfirmDialog prop delta** vs `components/ui/confirm-dialog`.
- **G6 ErrorState `retryLabel` → `labels.retry`**.
- **G7 no toggle-group** (Layout hidden surfaces).
- **G8 no detail pane exists today** — `MasterDetail` is additive UX, not a drop-in.
- **G9 DashboardGrid per-widget state assumes independent loads** — Storage loads once.
- **G10 no stored-secret pattern** — blank-means-keep must be preserved by the host.

## Shim status (1.2)

`web/src/facet-components.d.ts` now mirrors the v1.0.0 public API instead of the
earlier partial/hand-written shape: full `DataTableProps`/`MasterDetailProps`/
`FormDialogProps`/`FilterBarProps`/`KPIRowProps`/`DashboardGridProps`, all six state
components, and the shared `ActionItem`/`EmptyStateConfig`/`ErrorStateConfig`/
`FieldDef`/`FormValues`/`SchemaLike`/`Period*` types. `DataTable`/`MasterDetail`
are generic over the row type, so `<DataTable<Service>>` infers callbacks.

Do **not** re-add `"@finddatatechnology/facet-components": "file:…"` to
`web/package.json`: the local install would shadow the shim with an untyped module
and silently degrade every prop to `any` (commit 5878594; see D2).

## Baseline (1.3)

Line counts under `web/src/components/settings/` (v1, before the migration):
`ConnectorBindingsView 602`, `StorageSection 597`, `SearchServiceCard 415`,
`MandateSection 343`, `CredentialDoors 314`, `LayoutSection 304`, `DevicesSection 301`,
`ConnectionsSection 292`, `sections.ts 288`, `SettingsDialog 274`, `DelegationSection 250`,
`BrandingSection 234`, `MandateIntakeSection 195`, `RolesSection 187`, `WeChatAppSection 176`,
`GeneralSection 100`, `AccountSection 94`, `PairingSection 90`, `StatusSection 64`,
`QrCode 35` — total **5155**.

`states-kit` inside the settings subtree: **1 file** (`CredentialDoors.tsx:37`).
Kit consumers today: `main.tsx` (styles), `pages/FacetComponentsSentinel.tsx`,
`pages/ResourcesPage.tsx` (states only).

Green at baseline (node, this machine):

```
node --test scripts/test-layout-registry-agreement.mjs   # 12 pass
node --test scripts/test-layout-resolution.mjs           # 31 pass
node --test scripts/test-layout-storage.mjs              # 28 pass
node --test scripts/test-credential-doors.mjs            # 14 pass
node --test scripts/test-connect-panels.mjs               # 3 pass
node --test scripts/test-websearch-settings.mjs           # 7 pass
```

E2E settings specs (`settings-modal`, `settings-devices`, `settings-wechat-app`,
`settings-mandate`, `settings-mandate-intake`, `settings-disclosure-levels`) are CI's
job per the machine rule; they are the behavioral judge for each wave.

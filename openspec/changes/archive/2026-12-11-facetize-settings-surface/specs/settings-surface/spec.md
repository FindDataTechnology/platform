# settings-surface (delta)

## MODIFIED Requirements

### Requirement: Settings modal surface

The web UI SHALL provide a Settings modal that overlays the current view rather than replacing it. The modal SHALL organize its sections into three stable groups, in order — **Basics（常规）**, **Capabilities（能力）**, **Management（管理）** — holding exactly thirteen sections:

- Basics（常规）: **General（通用）**, **Account（账户）**, **Pairing（配对与绑定）**
- Capabilities（能力）: **Connections（连接）**, **Models（模型）**
- Management（管理）: **User roles（用户角色）**, **Workbench layout（工作面布局）**, **Delegation（委托策略）**, **Mandate（委托状）**, **Mandate intake（事项接入）**, **Deployment branding（部署品牌）**, **System Status（系统状态）**, **Storage（存储与备份）**

Each section SHALL be identified by a stable slug which forms part of its URL and SHALL NOT change: `general`, `account`, `pairing`, `connections`, `models`, `roles`, `layout`, `delegation`, `mandate`, `mandate-intake`, `branding`, `status`, `storage`.

`pairing` SHALL be the single section that binds the current account to external clients, and SHALL present three internal tabs — 小程序 (mini program), 桌面应用 (desktop app), 机器 (machine) — because all three mint from the same single-use 5-minute bind-code pool. The retired `devices` and `wechat-app` slugs SHALL remain addressable as aliases of `pairing` and SHALL open it with the corresponding tab preselected (`devices` → 桌面应用, `wechat-app` → 小程序); they SHALL NOT be separate sections. Their deep links, including `/settings/devices?bindcode=<code>` and `/settings/wechat-app?bindcode=<code>`, SHALL keep working and SHALL keep preselecting their tab.

`mandate` SHALL present the authority matrix (per-domain mode, quota, expiry, revoke window) and `mandate-intake` SHALL present which matters enter which domain plus the consistency evidence for raising a domain's autonomy; they SHALL remain separate sections because one answers "how far may the agent act" and the other "what reaches it". `storage` SHALL present read-only storage usage and backup state, and SHALL be admin-only when auth is on, matching its server-side gate.

The former `channels` section SHALL leave the Settings modal entirely and become a nav surface at `/channels` (per `app-navigation` and `social-bot-channels`); `/settings/channels` and `/bots` SHALL redirect to `/channels`, and the bots management page SHALL no longer render inside the modal. The former `diagnostics` section SHALL be merged into `status` as a tab (状态 = 健康 + 逐回合追踪); the `diagnostics` slug SHALL remain addressable as an alias of `status` opening the per-turn trace tab, and `/trace` SHALL keep redirecting there.

The former `websearch` section is retired as a rendered section; its `/settings/websearch` URL SHALL redirect to `/settings/connections?panel=search` (per `connection-center`) so existing deep links keep resolving — the slug remains stably addressable through this redirect rather than as a section pane. The former Tools & Skills section and its `skills` address, and the former Plugins section and its `plugins` address, SHALL leave the Settings modal entirely, because the capability markets are work surfaces and not configuration: `/settings/mcp`, `/settings/skills`, and `/settings/plugins` SHALL be route-level redirects to the 工具, 技能, and 插件 tabs of the 素材市场 surface at `/agents` (per `app-navigation`), and SHALL NOT open the Settings modal with any section active. They SHALL NOT be section aliases: an alias opens the modal on a canonical section, and the modal must not open at all here. `models` SHALL NOT leave: models are configuration, not a marketplace, so the Models section stays a plain Settings section. The former `packs` and `presets` sections are retired from Settings; their `/settings/packs` and `/settings/presets` URLs redirect to the corresponding `/agents` sub-tabs (per `agent-catalog`). Section labels SHALL resolve from the internationalization resource bundle keyed by the stable slug, so the label follows the active locale while the slug, ordering, and icon remain stable; user-facing zh-CN copy SHALL use user-language terms (连接, 模型, 用户角色, 工作面布局, 委托策略, 部署品牌) and SHALL NOT surface developer vocabulary such as "MCP" in section labels.

The modal SHALL present an in-modal search field above the section list that filters the sections by their label text in the active locale. Filtering SHALL be client-side, over the already-resolved list, and SHALL NOT bypass resolved-layout hiding, section predicates, or the admin-only rules: a section hidden by layout or predicate SHALL NOT become visible because its label matches the query. With an empty query the list SHALL render unchanged; a query that matches no section SHALL render an explicit no-match line rather than an empty pane.

The modal SHALL be dismissible and SHALL restore the user to the view they opened it from, with that view's scroll position preserved.

The **User roles**, **Workbench layout**, **Deployment branding**, and **Storage** sections SHALL be admin-only when auth is on and visible to everyone when auth is off, matching the server-side gates on their routes (per `role-system`, `layout-configuration`, and `customer-data-custody`).

The rendered section list SHALL honor the resolved layout for the user (per `layout-configuration`): the factory preset renders the full canonical list above; a narrower preset hides sections, and deployment-hiding is terminal.

The rendered section list SHALL be generated only from registry-resolved slugs: every section the modal can render SHALL exist in the `settings` surface registry, and every settings section definition SHALL be registered. A section definition absent from the registry SHALL NOT be silently dropped from the modal without a test-visible failure — the section definitions and the surface registry SHALL agree, so a section cannot exist in one place and not the other. That agreement SHALL hold over exactly the thirteen canonical sections above: `mcp`, `skills`, and `plugins` SHALL NOT appear on either side, because they are redirects into the market rather than sections.

A section's declared group SHALL agree with its position in the canonical section list: members of a group SHALL be listed contiguously, and the modal SHALL render a group heading exactly once per group, at the group's first visible member. A group with no visible member SHALL render no heading.

#### Scenario: modal overlays the current view

- **WHEN** the user opens Settings from the chat view
- **THEN** the Settings modal SHALL render above the chat view
- **AND** the chat view SHALL remain mounted beneath the modal
- **AND** the chat view SHALL NOT be unmounted or remounted

#### Scenario: canonical section set and ordering

- **WHEN** the Settings modal renders for an admin (or auth is off) under the factory preset
- **THEN** it SHALL present exactly thirteen sections in three groups, Basics, Capabilities, Management, in that order: General, Account, Pairing; Connections, Models; User roles, Workbench layout, Delegation, Mandate, Mandate intake, Deployment branding, System Status, Storage
- **AND** each section label SHALL be resolved from the i18n bundle under a stable key
- **AND** the section slugs, grouping, and ordering SHALL NOT change when the active locale changes
- **AND** no Packs, Custom presets, Channels, or Diagnostics section SHALL be present
- **AND** no Tools & Skills, MCP, Skills, or Plugins section SHALL be present
- **AND** the Models section SHALL be present
- **AND** each group heading SHALL appear exactly once, at the first section of its group

#### Scenario: group membership agrees with list position

- **WHEN** the modal renders the section list in canonical order
- **THEN** consecutive sections with different declared groups SHALL be exactly the group boundaries, so each of Basics, Capabilities, Management is listed contiguously
- **AND** no group heading SHALL be re-emitted after the list has moved past that group
- **AND** a section whose declared group disagrees with its position SHALL fail the settings registry test rather than render an interleaved heading

#### Scenario: every section definition is registry-resolved

- **WHEN** the settings section definitions are compared with the `settings` entries of the surface registry
- **THEN** the two sets of canonical slugs SHALL be equal, and each SHALL contain exactly the thirteen slugs general, account, pairing, connections, models, roles, layout, delegation, mandate, mandate-intake, branding, status, storage
- **AND** a slug present in one and absent from the other SHALL fail a test-visible check
- **AND** `mcp`, `skills`, and `plugins` SHALL be absent from both sets
- **AND** the modal SHALL render no section that the surface registry does not resolve

#### Scenario: delegation is reachable from the list

- **WHEN** an admin (or auth off) opens the Settings modal under the factory preset
- **THEN** the Management group SHALL list the Delegation section
- **AND** selecting it SHALL open `/settings/delegation` with the delegation pane active
- **AND** its heading SHALL render within the single Management run, not interleaved into another group

#### Scenario: mandate and mandate-intake stay separate doors

- **WHEN** the user opens `/settings/mandate`
- **THEN** the authority matrix section SHALL be active
- **WHEN** the user opens `/settings/mandate-intake`
- **THEN** the intake-and-evidence section SHALL be active
- **AND** neither slug SHALL be an alias of the other

#### Scenario: storage is admin-gated like its route

- **WHEN** auth is on and a non-admin user opens Settings
- **THEN** the Storage section SHALL NOT render in the Management group
- **AND** navigating directly to `/settings/storage` SHALL resolve per the unrecognized-slug rule
- **WHEN** auth is off
- **THEN** the Storage section SHALL render for everyone

#### Scenario: pairing section with three tabs and alias deep links

- **WHEN** the user opens `/settings/pairing`
- **THEN** the section SHALL present three tabs, 小程序, 桌面应用, and 机器, which draw from the same single-use 5-minute bind-code pool
- **WHEN** the user opens `/settings/devices`
- **THEN** the Pairing section SHALL be active with the 桌面应用 tab preselected
- **WHEN** the user opens `/settings/wechat-app`
- **THEN** the Pairing section SHALL be active with the 小程序 tab preselected

#### Scenario: status hosts health and per-turn trace

- **WHEN** the user opens `/settings/status`
- **THEN** the System Status section SHALL be active with the health tab preselected
- **WHEN** the user opens `/settings/diagnostics`
- **THEN** the System Status section SHALL be active with the per-turn trace tab preselected

#### Scenario: search filters sections by label

- **WHEN** the user types a query into the in-modal search field
- **THEN** the section list SHALL show only sections whose label in the active locale contains the query
- **AND** clearing the query SHALL restore the full resolved list
- **WHEN** the query matches no section
- **THEN** the list SHALL render an explicit no-match line rather than an empty pane

#### Scenario: search never widens the visible set

- **WHEN** the resolved layout or a section predicate hides a section, and the user types text matching that section's label
- **THEN** the section SHALL remain hidden
- **AND** no `/settings/<slug>` navigation SHALL be possible to a section the resolver did not return

#### Scenario: retired websearch section redirects to connections

- **WHEN** the user navigates to `/settings/websearch` (typed, bookmarked, or from an old deep link)
- **THEN** the router SHALL redirect to `/settings/connections?panel=search`
- **AND** the Settings modal SHALL open with the connections section active and the search-service card prominent

#### Scenario: roles and layout sections hidden from non-admins

- **WHEN** auth is on and a non-admin user opens Settings
- **THEN** the Management group renders without the User roles and Workbench layout sections
- **AND** navigating to `/settings/roles` or `/settings/layout` directly resolves per the unrecognized-slug rule (first visible section fallback)

#### Scenario: dismissing restores the underlying view

## ADDED Requirements

### Requirement: Settings sections render through the paradigm component kit

Every async-data-bearing Settings section SHALL render its list, detail, form, filter, and loading/empty/error/confirm states through the shared paradigm-component kit (`@finddatatechnology/facet-components`) rather than hand-written per-section implementations.

This requirement SHALL NOT change any section's externally observable behavior: slugs, deep links, REST contracts, and the connect-card fill flows SHALL remain exactly as today.

#### Scenario: a settings section keeps its behavior across the engine swap

- **WHEN** any migrated section (e.g. Storage or Connections) is opened before and after the migration
- **THEN** the rendered information, interactions, and deep-link addresses SHALL be identical
- **AND** a failing data read SHALL still render a named error with a retry control, never an empty or zero-state conclusion

#### Scenario: new settings code uses the kit

- **WHEN** a new Settings section or panel is added
- **THEN** its loading/empty/error/confirm surfaces SHALL come from the paradigm kit
- **AND** a hand-rolled duplicate of those four states inside `web/src/components/settings/` SHALL fail review per this requirement

#### Scenario: connect-card fill flows are not regressed

- **WHEN** the Connections section renders after the migration
- **THEN** every connect card's mint / paste / disconnect flow SHALL remain reachable and functional at its existing `?panel=` anchor
- **AND** the CredentialDoors overview SHALL remain a pure navigation block over those cards, deleting no fill surface (per `settings-connect-center`)

### Requirement: Legacy states-kit gains no new settings consumers

The legacy `states-kit` module SHALL NOT gain new consumers under `web/src/components/settings/`. Existing consumers elsewhere in the app are out of scope; deleting the module is not part of this capability.

#### Scenario: settings subtree stops importing states-kit

- **WHEN** the migration completes and the settings subtree is grepped for `states-kit` imports
- **THEN** no file under `web/src/components/settings/` SHALL import it
- **AND** files outside that subtree SHALL be unaffected

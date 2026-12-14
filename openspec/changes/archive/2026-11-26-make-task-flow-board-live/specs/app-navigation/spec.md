# Spec Delta

## MODIFIED Requirements

### Requirement: Left sidebar navigation shell with a canonical tab set

The web UI SHALL provide a persistent left sidebar navigation whose entries are rendered from the unified surface registry (per `layout-configuration`) resolved through the deployment→role→user layout chain, with platform predicates applied and arranged into the nav families of `sidebar-nav-families`. The factory `standard-snapshot` preset SHALL render, in this order, seven top-level entries — four of them families and three of them standalone tabs:

1. Inbox 待办 (standalone)
2. Chat 对话 (standalone)
3. 知识 family `knowledge`: Knowledge 资料库, Resources 成果, Memory 记忆
4. 构建 family `build`: Agents 素材市场, Tuning 调优
5. 运行 family `run`: Fleets 智能体团队, Machines 机器, Flows 流转, Fleet 本机运行时 (desktop-only predicate)
6. Tasks 自动化 (standalone)
7. 接入 family `access`: Apps 应用, Channels 渠道, Zhiyu 智语

Within a family, render order SHALL equal registry order; family order SHALL equal `NAV_FAMILIES` order. The canonical tab set SHALL therefore contain exactly fourteen visible entries on the web and fifteen on the desktop shell (which adds Fleet). No surface outside this set SHALL render as a nav tab. These are the application's *work surfaces* — views the user visits to read or produce content. Operational and configuration surfaces SHALL NOT appear as nav tabs: **Models**, **System Status**, **Diagnostics**, and **Delegation** are Settings sections (see `settings-surface`; System Status is `/settings/status`, Diagnostics is a tab inside the status section, Delegation is its own section). The capability markets are work surfaces, not configuration: 工具 (MCP), 技能, and 插件 SHALL be tabs of the 素材市场 surface at `/agents`, and SHALL NOT be Settings sections or nav entries of their own. The build family SHALL carry no secondary Settings shortcut rows: its only children SHALL be its member entries — `agents`(素材市场) and `tuning` — and nothing else SHALL move. The pack marketplace SHALL NOT be a nav entry: the 素材市场 surface at `/agents` absorbs it as one of its own tabs, and `/packs` redirects into that tab (per *Exactly one pack-market doorway in the product*). The registry SHALL also carry the 蓝图构造间 `blueprints` slug, whose nav entry is retired into the workspace redirect (per `layout-configuration`), so it renders no tab; `/blueprints` and `/studio` continue to redirect out to the facet studio. The legacy "Dashboard" and "Documents" top-level entries SHALL remain absent, and the legacy `/extensions` parent route SHALL NOT be registered.

The 素材市场 surface at `/agents` SHALL be the product's single material market. Its internal tab set SHALL be exactly five tabs in this order — 智能体 (`agents`) · 工具 (`tools`) · 技能 (`skills`) · 插件 (`plugins`) · 我的 (`mine`) — and that tab contract is governed by `agent-catalog`. A stored tab value `market` SHALL normalize to `agents`, a stored `mine` SHALL stay `mine`, and the retired hub slugs SHALL keep their existing aliases. The entry's label change from 智能体市场 to 素材市场 SHALL NOT change its slug `agents`, its icon, or its testid, because the slug is public API.

Each nav entry SHALL correspond to exactly one main-content panel. The Resources panel is the resources page at `/resources`; the Agents panel is the 素材市场 surface at `/agents`, whose internal tabs are governed by `agent-catalog`; the Tuning panel is the tuning surface at `/tuning` (skill-candidate review plus persona revision); the Channels panel is the channels surface at `/channels`. The routes (`/inbox`, `/chat`, `/knowledge`, `/resources`, `/memory`, `/agents`, `/tuning`, `/fleets`, `/machines`, `/flows`, `/fleet`, `/tasks`, `/apps`, `/channels`, `/zhiyu`) SHALL follow the existing rule that the registry slug IS the route segment, and SHALL NOT change as a result of regrouping. On initial load the UI SHALL activate the surface named by the resolved landing (per `layout-configuration`), and SHALL activate Chat when no layer declares one. A landing SHALL NOT be honoured for a surface the same resolution removed: when the resolved landing names a surface absent from the resolved primary navigation, the UI SHALL activate Chat instead. The route the browser is on SHALL be the landing route, so a reload, a bookmark, or a shared link reproduces the same first screen; arriving on any registered nav route directly SHALL still open that surface, and the landing SHALL NOT override an explicit deep link. The sidebar SHALL mark the active surface by matching the current route, never by remembering a previously-activated tab. The sidebar session-list region SHALL remain visible regardless of which nav entry is active, and SHALL carry a visible project switcher above the session list (per `sidebar-workspaces`).

The displayed label of each entry SHALL be resolved from the i18n bundle keyed by the registry's stable slug, so the label follows the active locale while the entry's identity, icon, and testid are stable. The zh-CN display names SHALL be user-language — Inbox 待办, Chat 对话, Knowledge 资料库, Resources 成果, Memory 记忆, Agents 素材市场, Tuning 调优, Fleets 智能体团队, Machines 机器, Flows 流转, Fleet 本机运行时, Tasks 自动化, Apps 应用, Channels 渠道, Zhiyu 智语 — with the family names 知识 / 构建 / 运行 / 接入. Preset resolution SHALL be able to hide or reorder entries (per `layout-configuration`), never to add surfaces absent from the registry; platform predicates are absolute, so no preset can conjure the desktop `fleet` entry in a browser. Retired and legacy routes SHALL keep resolving so no stored deep link dead-ends: `/documents` → `/knowledge`, `/bots` → `/channels`, `/settings/channels` → `/channels`, `/trace` → the Settings diagnostics tab (inside the status section), `/dashboard` → `/settings/status`, `/models` → its Settings section, and `/mcp`, `/skills`, `/settings/mcp`, `/settings/skills`, `/settings/plugins`, and `/extensions` → the corresponding tab of the 素材市场 surface (per `settings-surface`, which owns those redirects).

#### Scenario: initial load shows the Chat tab

- **WHEN** the page loads with no layout data anywhere (factory preset) in a browser
- **THEN** the sidebar SHALL render the seven top-level entries 待办, Chat, 知识〔资料库·成果·记忆〕, 构建〔素材市场·调优〕, 运行〔智能体团队·机器·流转〕, Tasks, 接入〔应用·渠道·智语〕 in that order
- **AND** the total number of visible nav entries SHALL be fourteen
- **AND** the Chat tab SHALL be the active tab
- **AND** the Chat panel SHALL be visible and all other panels SHALL be hidden
- **AND** no Extensions, Dashboard, Documents, Bots, Trace, Blueprints, or Packs top-level entry SHALL be present

#### Scenario: canonical top-level order and family membership

- **WHEN** the sidebar renders under the factory preset
- **THEN** the render order SHALL equal the `NAV_FAMILIES` order: the standalone Inbox entry, the standalone Chat entry, family `knowledge`, family `build`, family `run`, the standalone Tasks entry, family `access`
- **AND** family `knowledge` SHALL contain knowledge, resources, memory; family `build` SHALL contain agents, tuning; family `run` SHALL contain fleets, machines, flows, fleet; family `access` SHALL contain apps, channels, zhiyu
- **AND** within each family the member order SHALL equal registry order
- **AND** no nav entry SHALL sit outside this set

#### Scenario: desktop shell adds 本机运行时

- **WHEN** the sidebar renders inside the desktop shell
- **THEN** family `run` SHALL contain four entries and the total visible nav entries SHALL be fifteen
- **AND** the desktop-only entry SHALL be labelled 本机运行时 (Local Runtime) at `/fleet`

#### Scenario: fleet hidden on web by platform predicate

- **WHEN** the sidebar renders in a browser (not the desktop shell)
- **THEN** the 本机运行时 entry SHALL be absent even if a preset lists it
- **AND** family `run` SHALL render its remaining members without a placeholder row

#### Scenario: canonical tab ordering and labels

- **WHEN** the sidebar renders under the factory preset
- **THEN** each entry SHALL display a label resolved from the `common` i18n bundle under a stable key, alongside a stable icon and testid
- **AND** the entry's stable identifier and ordering SHALL NOT change when the active locale changes
- **AND** the zh-CN labels SHALL read 待办, 对话, 资料库, 成果, 记忆, 素材市场, 调优, 智能体团队, 机器, 流转, 本机运行时, 自动化, 应用, 渠道, 智语
- **AND** the zh-CN family labels SHALL read 知识, 构建, 运行, 接入
- **AND** the entry formerly labelled 机群 SHALL read 本机运行时 while keeping the slug `fleet` and its testid
- **AND** the entry labelled 素材市场 SHALL keep the slug `agents`, its icon, and its testid

#### Scenario: 流转 is reachable from the nav

- **WHEN** the user opens the sidebar
- **THEN** a 流转 entry SHALL be present in family `run` at `/flows`
- **AND** activating it SHALL render the task-flow board at `/flows`
- **AND** the task-flow board SHALL no longer be reachable only by typing its URL

#### Scenario: routes follow the registry slug

- **WHEN** the user activates any nav entry
- **THEN** the router SHALL navigate to `/<slug>` for that registry slug
- **AND** the panel for that slug SHALL render
- **AND** regrouping SHALL NOT rename any route

#### Scenario: 调优 is reachable from the nav

- **WHEN** the user opens the sidebar
- **THEN** a 调优 entry SHALL be present in family `build`
- **AND** activating it SHALL render the tuning surface at `/tuning`
- **AND** the tuning surface SHALL no longer be reachable only by typing its URL

#### Scenario: 渠道 moves from Settings into the access family

- **WHEN** the user opens the sidebar and then the Settings modal
- **THEN** a 渠道 entry SHALL be present in family `access` at `/channels` and SHALL render the channels surface
- **AND** the Settings modal SHALL NOT carry a channels section
- **AND** `/settings/channels` and `/bots` SHALL redirect to `/channels` so legacy links do not dead-end

#### Scenario: Documents tab renamed to Knowledge

- **WHEN** the user views the sidebar in any locale
- **THEN** the documents-library entry SHALL read Knowledge (zh-CN: 资料库) at `/knowledge`
- **AND** `/documents` SHALL redirect to `/knowledge` so legacy deep links do not 404

#### Scenario: Agents tab opens the builder hub

- **WHEN** the user activates the 素材市场 entry, or navigates directly to `/agents`
- **THEN** the 素材市场 surface SHALL render at `/agents`, keeping the slug `agents`, its icon, and its testid unchanged
- **AND** the four-zone builder hub this entry used to open SHALL NOT render — authoring lives in the facet studio, reached through this surface's explicit outbound entry

#### Scenario: Extensions parent is absent

- **WHEN** the user navigates to `/extensions`, `/extensions/mcp`, or `/extensions/skills`
- **THEN** the router SHALL redirect to the corresponding tab of the 素材市场 surface
- **AND** no Extensions parent page SHALL be rendered

#### Scenario: configuration surfaces are absent from the nav

- **WHEN** the sidebar renders
- **THEN** no nav tab SHALL be present for Models, System Status, Diagnostics, or Delegation
- **AND** no nav tab SHALL be present for MCP 工具, 技能, or 插件 either, although those are work surfaces and not configuration: they SHALL be reachable as tabs of the 素材市场 surface
- **AND** Models, System Status, Diagnostics, and Delegation SHALL be reachable only as Settings sections (per `settings-surface`)

#### Scenario: legacy routes still resolve

- **WHEN** the user opens `/documents`, `/bots`, `/settings/channels`, `/trace`, `/dashboard`, `/models`, `/mcp`, `/skills`, `/settings/mcp`, `/settings/skills`, `/settings/plugins`, `/extensions`, `/packs`, `/blueprints`, or `/studio`
- **THEN** `/documents` SHALL land on `/knowledge`; `/bots` and `/settings/channels` on `/channels`
- **AND** `/trace` SHALL open the Settings diagnostics tab inside the status section, and `/dashboard` SHALL open `/settings/status`
- **AND** `/models` SHALL open its corresponding Settings section
- **AND** `/mcp`, `/skills`, `/settings/mcp`, `/settings/skills`, `/settings/plugins`, and `/extensions` SHALL land on the corresponding tab of the 素材市场 surface
- **AND** `/packs` SHALL land on the corresponding tab of the `/agents` surface
- **AND** `/blueprints` and `/studio` SHALL redirect out to the facet studio
- **AND** no such legacy link SHALL 404 or dead-end

#### Scenario: Resources tab opens the resources page

- **WHEN** the user clicks the Resources entry, or navigates directly to `/resources`
- **THEN** the resources page SHALL render as the active panel

#### Scenario: 智能体市场 opens the market surface

- **WHEN** the user clicks the 素材市场 entry, or navigates directly to `/agents`
- **THEN** the 素材市场 surface SHALL render as the active panel
- **AND** the entry's slug, icon, and testid SHALL be unchanged from the previous 智能体 entry

#### Scenario: resolved layout hides a tab

- **WHEN** the resolved layout for a user omits the Apps entry
- **THEN** the sidebar renders family `access` without the Apps entry and `/apps` deep links still resolve (hidden surfaces keep their routes; only the entry disappears)

#### Scenario: preset cannot defeat a platform predicate

- **WHEN** a preset orders or lists the `fleet` slug while the app runs in a browser
- **THEN** no 本机运行时 entry SHALL render

#### Scenario: materials market opens on 智能体

- **WHEN** the user activates the 素材市场 entry, or navigates directly to `/agents` with no tab value
- **THEN** the surface SHALL render exactly five sub-tabs in this order: 智能体, 工具, 技能, 插件, 我的
- **AND** the 智能体 tab SHALL be active
- **AND** the entry's slug SHALL remain `agents`

#### Scenario: old ?tab=market still lands

- **WHEN** the user opens `/agents?tab=market` from a stored link
- **THEN** the 智能体 tab SHALL be active
- **AND** the surface SHALL NOT render an empty pane or a "market" tab of its own
- **AND** `/agents?tab=mine` SHALL continue to open the 我的 tab

#### Scenario: initial load honours a role landing

- **WHEN** the page loads for a non-administrator whose resolved landing is `/fleets` and whose resolved navigation still contains `fleets`
- **THEN** the browser is on `/fleets`, the 智能体团队 nav entry is active, and the Fleets panel is visible while the Chat panel is not
- **AND** reloading the page reproduces the same screen without a redirect flash to Chat

#### Scenario: a deep link is not overridden by the landing

- **WHEN** a user whose resolved landing is `/fleets` opens `/knowledge` directly or follows a bookmarked link
- **THEN** the 资料库 panel opens and no redirect to the landing occurs

#### Scenario: landing on a surface the resolution removed falls back to Chat

- **WHEN** a user's resolved landing is `/fleets` while the resolved navigation omits `fleets`
- **THEN** the UI activates Chat and the sidebar shows no 智能体团队 entry

#### Scenario: 待办 is reachable from the nav

- **WHEN** the user opens the sidebar
- **THEN** a 待办 entry SHALL be present as a standalone top-level entry at `/inbox`, outside every family
- **AND** activating it SHALL render the inbox surface
- **AND** no surface outside the registry SHALL render as a nav tab

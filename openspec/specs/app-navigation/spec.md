# app-navigation Specification

## Purpose
The application's left sidebar navigation shell: a canonical tab set (including the Bots entry) with exactly one visible panel per selected tab, the chat session list, the label-free drag-drop overlay, a single status-and-settings footer row, and the collapsible desktop navigation rail.

## Requirements

### Requirement: Left sidebar navigation shell with a canonical tab set

The web UI SHALL provide a persistent left sidebar navigation whose entries are rendered from the unified surface registry (per `layout-configuration`) resolved through the deployment→role→user layout chain, with platform predicates applied and arranged into the nav families of `sidebar-nav-families`. The factory `standard-snapshot` preset SHALL render, in this order, seven top-level entries — four of them families and three of them standalone tabs:

1. Inbox 待办 (standalone)
2. Chat 对话 (standalone)
3. 知识 family `knowledge`: Knowledge 资料库, Resources 成果, Memory 记忆
4. 构建 family `build`: Agents 素材市场, Tuning 调优
5. 运行 family `run`: Fleets 智能体团队, Machines 机器, Fleet 本机运行时 (desktop-only predicate)
6. Tasks 自动化 (standalone)
7. 接入 family `access`: Apps 应用, Channels 渠道, Zhiyu 智语

Within a family, render order SHALL equal registry order; family order SHALL equal `NAV_FAMILIES` order. The canonical tab set SHALL therefore contain exactly thirteen visible entries on the web and fourteen on the desktop shell (which adds Fleet). No surface outside this set SHALL render as a nav tab. These are the application's *work surfaces* — views the user visits to read or produce content. Operational and configuration surfaces SHALL NOT appear as nav tabs: **Models**, **System Status**, **Diagnostics**, and **Delegation** are Settings sections (see `settings-surface`; System Status is `/settings/status`, Diagnostics is a tab inside the status section, Delegation is its own section). The capability markets are work surfaces, not configuration: 工具 (MCP), 技能, and 插件 SHALL be tabs of the 素材市场 surface at `/agents`, and SHALL NOT be Settings sections or nav entries of their own. The build family SHALL carry no secondary Settings shortcut rows: its only children SHALL be its member entries — `agents`(素材市场) and `tuning` — and nothing else SHALL move. The pack marketplace SHALL NOT be a nav entry: the 素材市场 surface at `/agents` absorbs it as one of its own tabs, and `/packs` redirects into that tab (per *Exactly one pack-market doorway in the product*). The registry SHALL also carry the 蓝图构造间 `blueprints` slug, whose nav entry is retired into the workspace redirect (per `layout-configuration`), so it renders no tab; `/blueprints` and `/studio` continue to redirect out to the facet studio. The legacy "Dashboard" and "Documents" top-level entries SHALL remain absent, and the legacy `/extensions` parent route SHALL NOT be registered.

The 素材市场 surface at `/agents` SHALL be the product's single material market. Its internal tab set SHALL be exactly five tabs in this order — 智能体 (`agents`) · 工具 (`tools`) · 技能 (`skills`) · 插件 (`plugins`) · 我的 (`mine`) — and that tab contract is governed by `agent-catalog`. A stored tab value `market` SHALL normalize to `agents`, a stored `mine` SHALL stay `mine`, and the retired hub slugs SHALL keep their existing aliases. The entry's label change from 智能体市场 to 素材市场 SHALL NOT change its slug `agents`, its icon, or its testid, because the slug is public API.

Each nav entry SHALL correspond to exactly one main-content panel. The Resources panel is the resources page at `/resources`; the Agents panel is the 素材市场 surface at `/agents`, whose internal tabs are governed by `agent-catalog`; the Tuning panel is the tuning surface at `/tuning` (skill-candidate review plus persona revision); the Channels panel is the channels surface at `/channels`. The routes (`/inbox`, `/chat`, `/knowledge`, `/resources`, `/memory`, `/agents`, `/tuning`, `/fleets`, `/machines`, `/fleet`, `/tasks`, `/apps`, `/channels`, `/zhiyu`) SHALL follow the existing rule that the registry slug IS the route segment, and SHALL NOT change as a result of regrouping. On initial load the UI SHALL activate the surface named by the resolved landing (per `layout-configuration`), and SHALL activate Chat when no layer declares one. A landing SHALL NOT be honoured for a surface the same resolution removed: when the resolved landing names a surface absent from the resolved primary navigation, the UI SHALL activate Chat instead. The route the browser is on SHALL be the landing route, so a reload, a bookmark, or a shared link reproduces the same first screen; arriving on any registered nav route directly SHALL still open that surface, and the landing SHALL NOT override an explicit deep link. The sidebar SHALL mark the active surface by matching the current route, never by remembering a previously-activated tab. The sidebar session-list region SHALL remain visible regardless of which nav entry is active, and SHALL carry a visible project switcher above the session list (per `sidebar-workspaces`).

The displayed label of each entry SHALL be resolved from the i18n bundle keyed by the registry's stable slug, so the label follows the active locale while the entry's identity, icon, and testid are stable. The zh-CN display names SHALL be user-language — Inbox 待办, Chat 对话, Knowledge 资料库, Resources 成果, Memory 记忆, Agents 素材市场, Tuning 调优, Fleets 智能体团队, Machines 机器, Fleet 本机运行时, Tasks 自动化, Apps 应用, Channels 渠道, Zhiyu 智语 — with the family names 知识 / 构建 / 运行 / 接入. Preset resolution SHALL be able to hide or reorder entries (per `layout-configuration`), never to add surfaces absent from the registry; platform predicates are absolute, so no preset can conjure the desktop `fleet` entry in a browser. Retired and legacy routes SHALL keep resolving so no stored deep link dead-ends: `/documents` → `/knowledge`, `/bots` → `/channels`, `/settings/channels` → `/channels`, `/trace` → the Settings diagnostics tab (inside the status section), `/dashboard` → `/settings/status`, `/models` → its Settings section, and `/mcp`, `/skills`, `/settings/mcp`, `/settings/skills`, `/settings/plugins`, and `/extensions` → the corresponding tab of the 素材市场 surface (per `settings-surface`, which owns those redirects).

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

### Requirement: Selecting a tab shows its panel and hides the others
The UI SHALL switch the main content area to the selected tab's panel when the user clicks a sidebar tab. The previously active panel SHALL be hidden. The active tab SHALL be visually distinguished from inactive tabs.

#### Scenario: user switches tabs
- **WHEN** the user clicks the "Documents" tab while the Chat tab is active
- **THEN** the Documents panel SHALL become visible
- **AND** the Chat panel SHALL be hidden
- **AND** the "Documents" tab SHALL be marked active and the "Chat" tab SHALL be marked inactive

#### Scenario: only one panel visible at a time
- **WHEN** any tab is active
- **THEN** exactly one main-content panel SHALL be visible
- **AND** no two panels SHALL be visible simultaneously

### Requirement: Chat session list in the sidebar
The sidebar SHALL render a Workspaces session region containing a "+ New
chat" action, a Workspaces header (per the `sidebar-workspaces` capability),
and the persisted chat sessions grouped by their recorded workspace, each
row showing its title and last-updated time. The currently active session
SHALL be visually distinguished. Clicking a session row SHALL switch the
active chat to that session (governed by the `chat-history` capability). The
session list SHALL be refreshed when sessions are created, switched, or
updated. The "+ New chat" action SHALL navigate the main content area to the
chat view (the `/chat` route in the SPA) regardless of which view is
currently active, so the user lands on the fresh chat immediately; creating a
new chat from a non-chat view SHALL switch the user to the chat view rather
than leaving them on the current view.

#### Scenario: session list renders in the sidebar
- **WHEN** the page loads with one or more persisted sessions
- **THEN** the sidebar SHALL list each session's title and last-updated
  time, grouped under its recorded workspace
- **AND** the active session SHALL be highlighted

#### Scenario: new chat from the sidebar while on the chat view
- **WHEN** the user clicks "+ New chat" while the chat view is active
- **THEN** a new chat session SHALL be created and become the active session
- **AND** the session list SHALL refresh with the new session highlighted
- **AND** the main content area SHALL remain on the chat view

#### Scenario: new chat from a non-chat page
- **WHEN** the user clicks "+ New chat" while a non-chat view (e.g. Documents, Dashboard, History) is active
- **THEN** a new chat session SHALL be created and become the active session
- **AND** the main content area SHALL navigate to the chat view
- **AND** the session list SHALL refresh with the new session highlighted

#### Scenario: selecting a session switches chats
- **WHEN** the user clicks a session row
- **THEN** that session SHALL become the active chat
- **AND** its messages SHALL be rendered in the chat view

### Requirement: Drag-drop overlay is subtle and label-free
The drag-drop overlay SHALL NOT display a prominent text label such as "Drop files to add to documents". Drop feedback SHALL be conveyed by a transient toast and the chat-view document banner; the overlay, if shown during a drag, SHALL be a subtle visual affordance without prominent text.

#### Scenario: dragging a file shows no prominent label
- **WHEN** the user drags a file over the page
- **THEN** the overlay SHALL NOT display a prominent text label
- **AND** drop feedback SHALL be conveyed by the toast and/or the chat-view document banner

### Requirement: Sidebar footer is a single status-and-settings row
The sidebar footer SHALL contain exactly one row holding two elements: a connection-status indicator (a coloured dot plus a label reflecting the `connecting` / `connected` / `disconnected` states) and a settings button bearing a gear icon. Activating the settings button SHALL open the Settings modal (see `settings-surface`). The footer SHALL NOT contain an agent selector, a model chip, a "Clear chat" button, or a locale selector. The footer SHALL be present on every page, independent of the active view tab, because it is part of the persistent sidebar shell.

#### Scenario: footer renders only the status indicator and the gear
- **WHEN** the sidebar renders on any route
- **THEN** the footer SHALL display a connection-status indicator and a settings gear button
- **AND** the footer SHALL NOT render an agent selector, a model chip, a "Clear chat" button, or a locale selector

#### Scenario: gear opens the Settings modal
- **WHEN** the user activates the settings gear button in the footer
- **THEN** the Settings modal SHALL open (per `settings-surface`)
- **AND** the view the user was on SHALL remain rendered beneath the modal

#### Scenario: status indicator tracks the connection
- **WHEN** the WebSocket connection state changes between `connecting`, `connected`, and `disconnected`
- **THEN** the footer status indicator SHALL update its dot colour and its localized label to match the new state

### Requirement: The desktop navigation rail is collapsible

On md+ viewports the sidebar SHALL have exactly three states: **expanded**
(240px), **icon rail** (56px), and **hidden** (zero width). The icon rail SHALL
keep every visible navigation entry as an icon carrying its localized label as
its accessible name and tooltip, plus the connection status dot and the
workbench/settings entries, and SHALL remain 56px while the pointer moves over
it — hovering SHALL NOT widen the rail or move the content column; it SHALL only
surface the hovered entry's label as a tooltip.

The hidden state SHALL reserve no column at all: the content column takes the
full remaining width. While hidden the shell SHALL offer exactly one recall
affordance, and page headers SHALL reserve the gutter it occupies so no shell
control ever covers a page title or header action. Expansion from any state
SHALL be explicit — the rail's pin control (`nav-rail-pin`), the recall
affordance, or Ctrl/Cmd+B. Ctrl/Cmd+B SHALL toggle expanded against the last
non-expanded state in both directions, and activating the recall affordance
SHALL restore the expanded rail. Every state SHALL persist across reloads per
browser, and the below-md off-canvas drawer SHALL behave exactly as before.

#### Scenario: collapse from the header toggle

- **WHEN** the user clicks the collapse toggle on a desktop viewport
- **THEN** the rail collapses to the icon rail and the content column takes the
  remaining width

#### Scenario: hide the rail entirely

- **WHEN** the rail is in a non-hidden state and the user activates its hide control
- **THEN** the rail takes no width, the navigation is unreachable inline, and
  exactly one recall affordance is offered

#### Scenario: hidden costs the content nothing

- **WHEN** the rail is hidden on a desktop viewport
- **THEN** the content column spans the whole viewport width and no gutter,
  divider, or rail placeholder is reserved

#### Scenario: recall restores the expanded rail

- **WHEN** the rail is hidden and the user activates the recall affordance
- **THEN** the rail comes back in its expanded 240px form with the same nav
  content and the same active entry

#### Scenario: page titles are never covered

- **WHEN** the rail is in any state on a desktop viewport
- **THEN** no shell control floats over the content area's header title or its
  header actions, and page headers reserve the recall control's gutter while hidden

#### Scenario: restore while collapsed

- **WHEN** the rail is at the icon state and the user activates the rail's pin control
- **THEN** the rail is restored at 240px with the same nav content

#### Scenario: collapse keeps the navigation reachable

- **WHEN** the user clicks the collapse toggle on a desktop viewport
- **THEN** the rail shrinks to an icon rail that still shows one icon per visible
  navigation entry, and the content column takes the remaining width

#### Scenario: expanding from the keyboard

- **WHEN** the rail is at the icon or hidden state and a keyboard user activates
  the pin control (or presses Ctrl/Cmd+B)
- **THEN** the rail is expanded at 240px

#### Scenario: pin while expanded

- **WHEN** the rail is at the icon state and the user activates the rail's pin control
- **THEN** the rail stays expanded at 240px regardless of pointer position

#### Scenario: hover expands without moving the content

- **WHEN** the pointer enters the icon rail without clicking
- **THEN** the rail stays 56px and the content column does not move; only the
  hovered entry's label is offered as a tooltip

#### Scenario: keyboard toggle

- **WHEN** the user presses Ctrl/Cmd+B on a desktop viewport
- **THEN** the rail toggles between the expanded form and the last non-expanded
  state, and from the hidden state it returns expanded

#### Scenario: state persists across reloads

- **WHEN** the user sets the rail to the icon or hidden state and reloads the
  page on the same browser
- **THEN** the rail loads in that same state

#### Scenario: collapse persists across reloads

- **WHEN** the user collapses the rail to the icon rail and reloads the page on
  the same browser
- **THEN** the rail loads collapsed as an icon rail

#### Scenario: narrow viewport keeps the drawer

- **WHEN** the viewport is below md
- **THEN** the three-state toggle is not shown and the off-canvas drawer works
  as before

### Requirement: Workbench customization entry

The sidebar footer area SHALL offer a workbench customization entry (工作面定制) that opens the user's layout adjustment surface (per `layout-configuration`): toggling visibility and reordering of the surfaces visible to that user, plus a restore control returning the inherited layout. The entry SHALL be present for every user regardless of preset, operating only within the user-adjustment bounds defined by `layout-configuration`.

#### Scenario: entry visible for every user

- **WHEN** the sidebar renders for any authenticated user
- **THEN** the workbench customization entry SHALL be present and open the adjustment surface on activation

#### Scenario: adjustment bounded by inherited layout

- **WHEN** a surface is hidden by the user's role or deployment layer
- **THEN** the adjustment surface does not list it, and no control exists to re-reveal it

### Requirement: Exactly one pack-market doorway in the product

The `/packs` route SHALL NOT be a nav tab and SHALL NOT carry a nav entry of its own. The pack marketplace (market, 我的包, 创作草稿与发布) SHALL be a tab of the 智能体市场 surface at `/agents`, and `/packs` together with its former sub-routes SHALL redirect into the corresponding tab of that surface so no pack link dead-ends.

The product SHALL expose exactly one market doorway — that tab — and SHALL NOT carry an outbound link to a second, separately-hosted marketplace. The marketplace is internal: its catalogue is served by the deployment's own market plane (`PACK_MARKETPLACE=1` mounts it in-process on a single-process deployment; a gateway topology serves the same routes behind the same gateway), so a link leaving the product for "the marketplace" would present the same catalogue as a different product — and would move the user to another origin with another identity for no added capability. Neither a second in-product market entry (a duplicate nav entry, a duplicate market panel, a duplicated 我的包 area) nor an external market door SHALL exist.

The **authoring** entry SHALL remain: composing and publishing packs happens in the supply-domain Studio (facet), which is a different deployment surface of the same repository, not a second marketplace. That entry SHALL stay an explicit outbound link, labelled as the place where packs are built, and SHALL NOT be presented as "the market".

#### Scenario: /packs deep link lands inside the market surface

- **WHEN** the user opens `/packs`, or a stored link to a former packs sub-route such as the 我的包 or 创作草稿 area
- **THEN** the router SHALL land on the `/agents` surface with the matching tab active
- **AND** the link SHALL NOT 404 and SHALL NOT render a standalone packs page

#### Scenario: one in-product market doorway

- **WHEN** the user looks for the pack marketplace from the nav
- **THEN** the sidebar SHALL expose no packs entry
- **AND** the only in-product market doorway SHALL be the market tab of the `/agents` surface
- **AND** no outbound link to a separately-hosted marketplace SHALL be rendered

#### Scenario: one market doorway, no external market door

- **WHEN** the user looks for the pack marketplace from the nav
- **THEN** the sidebar SHALL expose no packs entry
- **AND** the only market doorway SHALL be the market tab of the `/agents` surface
- **AND** the surface SHALL NOT render a link leaving the product for a marketplace

#### Scenario: the authoring entry survives and is not called the market

- **WHEN** the user opens the market surface
- **THEN** an outbound entry to the supply-domain Studio SHALL be present and SHALL point at the Studio route
- **AND** that entry SHALL be labelled as authoring, never as the market

#### Scenario: no duplicated market panel

- **WHEN** the resolved layout includes the `agents` entry
- **THEN** the market content SHALL render in exactly one place inside the product
- **AND** no other nav entry or Settings section SHALL render a second market or 我的包 listing

### Requirement: Capability markets are work surfaces; models is configuration

The 素材市场 surface SHALL be the single nav-fronted home of the daily-use capability markets, and the 构建 family SHALL NOT carry shortcut rows that open the Settings modal. Those rows were the misplacement this change removes: a row that looked like navigation but opened a configuration modal conflated two different kinds of destination. The 模型 section is the one remaining capability that is configuration rather than marketplace, so it SHALL stay a plain Settings section reachable through the footer gear and SHALL have no nav-side shortcut of its own.

#### Scenario: no shortcut rows exist

- **WHEN** the sidebar renders under the factory preset in any locale
- **THEN** family `build` SHALL render its member entries 素材市场 and 调优 and nothing beneath them
- **AND** no 工具 / MCP, 插件, or 模型 shortcut row SHALL be present
- **AND** the total visible nav entry count SHALL be unaffected by the change

#### Scenario: the market is a nav surface, models is not

- **WHEN** the sidebar renders
- **THEN** 素材市场 SHALL be a nav entry whose tabs expose 智能体, 工具, 技能, 插件, and 我的
- **AND** Models SHALL NOT be a nav entry and SHALL NOT appear in any family
- **AND** Models SHALL remain reachable only at `/settings/models` through the Settings modal opened from the footer gear

### Requirement: 知识家族条目携带定位副标题

侧栏「知识」家族内的 资料库 / 成果 / 记忆 三个条目 SHALL 各自渲染一行定位副标题，说明其在智能体工作流中的角色（交给智能体的资料 / 智能体产出的成果 / 智能体记住的事）。定位副标题 SHALL 由 i18n 解析、随 locale 切换，且 SHALL 仅在「知识」家族成员上出现，不影响其他家族与独立条目的渲染。条目的 label 文本、slug、路由、icon、testid 与家族归属与顺序 MUST NOT 因副标题而改变；副标题缺失（i18n 未提供）时条目本身仍 SHALL 正常渲染、可点击、可选中。

#### Scenario: 三个知识条目各显示定位行

- **WHEN** 侧栏在 factory preset 下渲染「知识」家族
- **THEN** 资料库、成果、记忆三个条目各显示一行定位副标题
- **AND** 三个条目的 label、slug、测试 id 与家族归属均与改动前一致

#### Scenario: 副标题只属于知识家族

- **WHEN** 侧栏渲染「构建」「运行」「接入」等其他家族
- **THEN** 这些家族的成员条目不渲染定位副标题，条目的高度与排布与改动前一致

#### Scenario: 副标题不破坏导航

- **WHEN** 用户点击带副标题的资料库条目
- **THEN** 应用导航到 `/knowledge`，与无副标题时行为一致
- **AND** 当前路由的条目仍被标记为 active

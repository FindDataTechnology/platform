# connection-center Specification

## Purpose

设置「连接」分节：把散落在「技能与工具 → 商店」tab 与「网络搜索」分节里的用户级凭据连接与搜索接线收拢为唯一管理面，配可折叠品牌速查，并提供只读的连接状态聚合端点，供应用中心徽章（L1b）与对话内连接引导（L3）等下游消费。本能力只挪容器与聚合投影，不改变任何凭据模块的存储、铸造、注入与失效处理。

## Requirements

### Requirement: Connections section is the single home for user-level connections

The Settings modal SHALL provide a `connections` section (route `/settings/connections`), placed first in the Capabilities group. It SHALL host, as connect cards, every user-level credential surface that previously rendered inside the Tools & Skills market tab, plus the search wiring that previously rendered in the Network search section, plus the ciyuan account binding introduced by `ciyuan-account`:

- **万星·词元**（ciyuan account card）: zero-paste binding (ciyuan email + password → server-side mint), test / disconnect, and a secondary paste-`sk-` entry
- **FACET**（grouped brand card）: 工具市场登录（registry JWT）and 市场设备配对（facet-market device pairing）as two rows under one card
- **万星·连接器**: connector PAT accounts with slot list and active switching
- **产品线操作**: wire and lex ID-token mints（the former 万星 Caller row moves into the 万星·词元 card）
- **柏讯·模拟交易**: paper-trading token
- **搜索服务**: the user's own search key zone, plus the deployment shared-search wiring zone (relay configuration and pool health), the latter admin-only

Each card SHALL carry a one-sentence role subtitle stating what connecting it enables. The connect, disconnect, reconnect, and account-switch flows of the pre-existing cards SHALL behave unchanged — credential storage, minting, profile injection, and 401-stale handling of those modules are not altered by this capability.

The connect cards SHALL render as a responsive **card grid** rather than a single vertical column: two columns when the viewport leaves room, one column below that width, never dropping a card. Each card SHALL keep, without being opened, its brand mark, its name, its one-sentence role subtitle and **its own connection status presentation** — the panels already render their state inline (and that inline state is the single place it is derived), so the grid SHALL NOT add a second, duplicated status element on top of it. A card whose state is not yet known SHALL keep rendering its own unknown/not-configured presentation rather than asserting a state the server did not report. Changing the layout SHALL NOT change any card's connect, disconnect, reconnect, or account-switch behaviour, nor which element carries its `data-testid`.

The **连接器绑定账本**（connector-bindings ledger: the binding-first view listing each declared binding as satisfied / missing / stale / unwired / unmapped / undetermined）SHALL remain FIRST in reading order, because it answers "which of my installed packs still need something" and precedes the account cards. In the grid the ledger SHALL span the full width above the card grid and SHALL precede every connect card in both DOM order and keyboard tab order; it SHALL NOT be reflowed into a grid cell alongside the cards.

#### Scenario: the section renders all connect cards

- **WHEN** a signed-in user opens `/settings/connections`
- **THEN** the 万星·词元 card, the grouped FACET card, the connector card, the product-line card (wire + lex only), the paper-trading card, and the search-service card all render, each with its role subtitle

#### Scenario: connect flows work unchanged from the new home

- **WHEN** the user triggers any connect flow from the connections section (e.g. the registry silent-SSO popup, a connector cross-mint, a line re-mint)
- **THEN** the flow completes exactly as it did when the card lived in the market tab, and the resulting credential serves the same MCP services as before

#### Scenario: admin-only wiring stays admin-only

- **WHEN** a non-admin user opens the search-service card
- **THEN** the shared-search wiring zone is not rendered
- **AND** the user's own search key zone remains available

#### Scenario: cards render as a grid with visible status

- **WHEN** the section renders at the modal's width
- **THEN** the connect cards SHALL be laid out as a multi-column card grid, not one vertical column
- **AND** each card SHALL keep its brand mark, name, role subtitle, and its own inline connection state
- **WHEN** the viewport narrows
- **THEN** the grid SHALL collapse to a single column without dropping any card or any card's state

#### Scenario: the binding ledger precedes the cards

- **WHEN** the user has one or more applied packs declaring connector bindings, and opens the connections section
- **THEN** the 连接器绑定账本 SHALL render full-width above the card grid
- **AND** keyboard tab order SHALL reach the ledger's bindings before any connect card
- **AND** the ledger's per-binding states SHALL be the same satisfied / missing / stale / unwired / unmapped / undetermined set it reported before this change

### Requirement: Brand quick-reference in the connections section

The section SHALL present a collapsible brand quick-reference listing each ecosystem brand（万星·词元、FACET、万星·连接器、柏讯、识律）with a one-line description of what it is. It SHALL be collapsed by default and expandable in place; it SHALL NOT be a separate page or navigation target.

#### Scenario: quick reference collapses by default and expands in place

- **WHEN** the user opens the connections section
- **THEN** the quick-reference renders collapsed
- **AND** activating it expands the one-line-per-brand list inline without navigation

### Requirement: Connection panels are deep-linkable

Each connect card SHALL be addressable via a `panel` query parameter on `/settings/connections`（e.g. `/settings/connections?panel=registry`, `?panel=search`, `?panel=line-wire-customer`, `?panel=ciyuan-account`), so install gates, mint round-trips, and downstream surfaces can link directly to a specific card. The retired value `line-wanxing-caller` SHALL be treated as an alias of `ciyuan-account`. An unrecognized or absent `panel` value SHALL render the section normally without error.

Addressing a card SHALL keep its full existing semantics under the card grid: the addressed card SHALL be scrolled into view, SHALL receive focus, and SHALL be visually highlighted, exactly as it was in the former single-column layout. The panel ids SHALL NOT change when the layout changes: every id listed above, including the retired `line-wanxing-caller` alias, SHALL keep resolving to the same card in the grid.

The panel interaction SHALL take precedence over an active search filter: when a `panel` value is present, the addressed card SHALL be rendered regardless of the current filter text, and SHALL still be scrolled into view, focused, and highlighted. The section SHALL NOT silently drop the query text to make that happen — the filter input SHALL keep its text, and the section SHALL surface the fact that a filter is hiding other cards with an explicit, one-action way to clear it.

Deep links issued from outside the modal SHALL keep working as a contract, not a layout detail: install gates, app-center 去连接 actions, and line mint round-trips SHALL keep pointing at `/settings/connections?panel=<id>` and SHALL resolve to the same card in the grid. The grid SHALL NOT introduce a second link scheme, a nested route, or a modal-internal address that external callers would have to learn.

#### Scenario: panel deep link scrolls to and highlights the card

- **WHEN** a user opens `/settings/connections?panel=registry`
- **THEN** the connections section renders with the registry connect card prominent (scrolled into view or visually highlighted)

#### Scenario: ciyuan account panel is addressable, legacy alias resolves

- **WHEN** a user opens `/settings/connections?panel=ciyuan-account` or `?panel=line-wanxing-caller`
- **THEN** the 万星·词元 card is the one highlighted

#### Scenario: unknown panel degrades gracefully

- **WHEN** a user opens `/settings/connections?panel=nonsense`
- **THEN** the section renders normally with no card singled out and no error state

#### Scenario: anchors keep working in the grid

- **WHEN** a user opens `/settings/connections?panel=connector` with the cards laid out as a grid
- **THEN** the connector card SHALL be scrolled into view, focused, and highlighted
- **AND** no other card SHALL be highlighted
- **AND** the same holds for every existing panel id, including the `line-wanxing-caller` alias

#### Scenario: an addressed card wins over the active filter

- **WHEN** the user has typed a filter query that hides the 搜索服务 card, and then opens `/settings/connections?panel=search`
- **THEN** the search-service card SHALL render, be scrolled into view, receive focus, and be highlighted
- **AND** the filter input SHALL still contain the typed query
- **AND** the section SHALL offer a single explicit action that clears the filter and restores the unfiltered grid

#### Scenario: external deep links still land on their card

- **WHEN** an install gate, an app-center 去连接 action, or a line mint round-trip navigates to `/settings/connections?panel=<id>`
- **THEN** the Settings modal SHALL open on the connections section with that card addressed
- **AND** the caller SHALL require no change to the link it emits

### Requirement: Read-only connection status aggregation endpoint

The platform SHALL expose `GET /api/connections` returning, for the current user, a projection of every connection the connections section renders. Each entry SHALL carry a stable connection id, a display name, a state of `connected` / `stale` / `disconnected` / `not-configured`, and a short human-readable state reason where the underlying credential module provides one. The id set SHALL be `registry`, `facet-market`, `connector`, `line-wire-customer`, `line-lex`, `ciyuan-account`（display name 万星·词元; replaces the retired `line-wanxing-caller`）, `paper-trading`, `search`. The response MUST NOT contain credential material of any form — no tokens, keys, JWTs, or secrets, in any field or nesting. Entries SHALL be per-user: one user's response SHALL NOT reflect another user's connections, and with auth off the projection SHALL describe the machine-owner identity. The search entry SHALL additionally report whether a user search key is set, and for admins the shared pool's health summary.

The `connector` entry SHALL additionally carry a **binding projection** so downstream surfaces (settings card, app badges, chat guidance) can render per-requirement state without a second call: the applied packs that declare connector bindings, and per binding its key, provider, operation class, state (`satisfied` / `missing` / `stale` / `unwired` / `undetermined`; `deprecated` rows are omitted because they are history, not requirements), and whether it is optional; plus aggregate counts (bindings total, unresolved, unwired). The projection MUST NOT carry binding tokens, PAT ids, connection credentials, or connection ids of providers the user has not authorized.

#### Scenario: aggregation returns states for every connection

- **WHEN** a signed-in user requests `GET /api/connections`
- **THEN** the response contains one entry per connect card with its state — including `ciyuan-account` and no `line-wanxing-caller` — and nothing else

#### Scenario: no credential material in the payload

- **WHEN** the aggregation response is inspected for any connected entry
- **THEN** no field at any nesting level contains a token, key, or credential value — states only

#### Scenario: per-user isolation

- **WHEN** user A has connected the connector and user B has not
- **THEN** user B's aggregation response reports the connector as disconnected, with no trace of user A's accounts

#### Scenario: stale credentials surface as stale

- **WHEN** a user's registry JWT has expired, a connector PAT was revoked upstream, or a ciyuan account probe returned 401
- **THEN** the corresponding entry reports `stale` with the module's reason

#### Scenario: connector entry carries binding projection

- **WHEN** the user has applied a pack that declares connector bindings
- **THEN** the `connector` entry lists each binding with its state and optional flag, plus unresolved and unwired counts

#### Scenario: binding projection leaks nothing

- **WHEN** the binding projection is inspected
- **THEN** it contains no binding token, no PAT id, and no connection id for providers the user has not authorized

#### Scenario: 无绑定用户投影为空集

- **WHEN** 用户未应用任何声明连接器绑定的包
- **THEN** `connector` 条目的绑定投影为空列表、计数为零，且不报错

### Requirement: Connections section is searchable and scannable

The connections section SHALL present its connect cards as a scannable card grid（multi-column at the modal's width, single column at narrow widths）and SHALL provide a client-side search/filter field above the grid that filters the cards by card name and by the card's one-sentence role subtitle, matched in the active locale. Filtering SHALL be client-side over the already-rendered card set; it SHALL NOT change any card's connection state, mount, or unmount a card's connect controls, and it SHALL NOT hide the 连接器绑定账本.

The filter SHALL never silently discard user input state. A card holding unsaved form state — a typed-but-unsubmitted secret, a pasted key, a selected-but-unconfirmed account — SHALL NOT be unmounted by filtering: **filtering hides, it never unmounts**, so a non-matching card leaves the visual flow without losing the state its panel owns. The mechanism is deliberate: no panel exposes an "has pending input" signal, so deriving one per panel would be a guess, while keeping the component mounted is exact by construction. The filter text SHALL remain untouched by any other interaction (a `panel` deep link included), and the user SHALL always be able to clear the filter explicitly by emptying the field.

With an empty query the grid SHALL render every card unchanged. A query that matches no filterable card SHALL render an explicit no-match line rather than an empty grid region.

#### Scenario: filtering down to one card

- **WHEN** the user types a query into the connections filter that matches only the 搜索服务 card's name or role subtitle in the active locale
- **THEN** the grid SHALL show that card and hide the other connect cards without unmounting any of them
- **AND** the 连接器绑定账本 SHALL remain rendered above the grid
- **AND** the retained card's connect controls SHALL be the same controls, with unchanged behaviour and `data-testid`

#### Scenario: clearing the filter restores the full grid

- **WHEN** the user activates the clear-filter control, or empties the filter field
- **THEN** every connect card SHALL render again in its original grid position and order
- **AND** no card's connection state SHALL change as a result of the filter having been applied and cleared

#### Scenario: an addressed card remains reachable while a filter is active

- **WHEN** a filter query is active and a `panel` deep link addresses a card the query does not match
- **THEN** that card SHALL be rendered, scrolled into view, focused, and highlighted
- **AND** the filter field SHALL keep the user's query
- **AND** the user SHALL be able to clear the filter in one action to see the full grid again

#### Scenario: a card holding pending input is never discarded by filtering

- **WHEN** the user has typed a secret or pasted a key into a card's form without submitting, and then types a filter query that does not match that card
- **THEN** that card SHALL remain rendered and marked as retained because it holds pending input
- **AND** the typed value SHALL NOT be cleared, unmounted away, or otherwise lost
- **AND** a query matching no card at all SHALL still render an explicit no-match line rather than an empty grid region

### Requirement: 连接器已连 SaaS 清单的只读投影

平台 SHALL expose `GET /api/connector/inventory`，返回当前用户**在连接器里已配置的连接**清单，使设置页能回答「我到底连了哪些外部系统」——不再只有「我的账号」与「包要什么」两半。

每行 SHALL 携带：连接器的 provider service id、连接名、authType（连接器不报告时省略），以及该 provider 是否被**某个已应用的包**声明（与绑定账本同一份来源：包声明 + 角色映射解析后的 provider 集合）。「被包声明」SHALL 按 provider 判定，SHALL NOT 按连接名判定。

该投影 MUST NOT 出现在 `GET /api/connections` 的响应里：聚合端点被应用中心徽章、对话内连接引导等面广泛读取，而本投影需要对连接器发起一次外部请求；把它挂在聚合上会让一个不可达的连接器拖慢每一个读连接状态的页面。

#### Scenario: 自建连接可见

- **WHEN** 用户在自己的连接器账号下连了 GitHub，但没有任何已装包声明 GitHub
- **THEN** 清单包含该行，并标注它不被任何包要求

#### Scenario: 被包要求的连接有来源标注

- **WHEN** 用户连了 `kingdee-cloud` 且某个已应用包的绑定解析后声明了该 provider
- **THEN** 该行标注为「包要求」，与自建行可区分

### Requirement: 清单的读不到与读到空必须分开

投影 SHALL 区分「无法读取」与「读到零条」两种事实：没有可用账号、凭据失效、连接器不可达或超时 SHALL 报告为**未知**（明确的失败码，MUST NOT 以空数组呈现）；连接器正常应答且该用户名下没有任何已配置连接时 SHALL 报告为空数组。

投影 MUST NOT 在响应里出现任何 token、PAT id、密钥或其它凭据材料，也包括连接器侧的内部 id；只有 service、连接名、authType 与来源标注。

#### Scenario: 读不到不等于空

- **WHEN** 用户没有 active 连接器账号、或该账号 PAT 已失效、或连接器不可达/超时
- **THEN** 投影报告为未知（失败码），MUST NOT 报告为零条连接

#### Scenario: 真·空清单

- **WHEN** 连接器正常应答且该用户名下没有任何已配置连接
- **THEN** 投影为空数组，UI 呈现「还没有连接」而不是「无法读取」

#### Scenario: 投影不含凭据

- **WHEN** 检查投影的任意字段与任意嵌套层级
- **THEN** 不出现 token、PAT id、密钥、连接器内部 id

### Requirement: 清单行可深链到连接器的连接表单

每一行 SHALL 可深链到连接器侧该 provider 的连接表单（`{connector origin}/me?add=<service>`），使「去连一个新的」与「去改这一个」落在同一个表单上。连接器 origin 缺席的部署（自托管未接连接器）SHALL 不渲染该链接，而不是渲染一个空跳。

#### Scenario: 行尾深链直达该 provider 的表单

- **WHEN** 用户点击某清单行的「前往连接器」
- **THEN** 新标签打开连接器 origin 的 `/me?add=<该行 service>`，落点已预填该 provider

#### Scenario: 无连接器行的部署不给空跳

- **WHEN** 部署的 `mcp.json` 没有 connector 行
- **THEN** 不渲染目录深链，投影报告为未知，页面不报错

### Requirement: 设置页连接器卡片呈现该清单

设置 → 连接的「万星·连接器」卡片 SHALL 呈现该清单，紧接在账号列表之后；每行 SHALL 呈现 provider 名、连接名（与 provider 名不同时）与来源标注，并在 origin 可用时呈现深链。UI SHALL 用两句不同的话分别表达「无法读取」与「还没有连接」。

#### Scenario: 卡片呈现已连清单

- **WHEN** 已登录用户在设置 → 连接打开连接器卡片，且其连接器账号下有已配置连接
- **THEN** 卡片在账号列表之后逐行呈现这些连接，自建行与包要求行可区分

#### Scenario: 两种空状态措辞不同

- **WHEN** 清单为未知
- **THEN** 卡片呈现「无法读取」类措辞（并说明可能原因）
- **WHEN** 清单为真·空
- **THEN** 卡片呈现「还没有连接」类措辞
- **AND** 两者 MUST NOT 复用同一句话

#### Scenario: 无包无账号也不空白

- **WHEN** 用户既没有装任何声明绑定的包，也还没连过任何 SaaS
- **THEN** 卡片仍呈现清单区的空态与「去连接器浏览」入口，而不是整段消失

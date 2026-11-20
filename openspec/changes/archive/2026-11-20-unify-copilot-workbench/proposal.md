# Proposal

## Why

用户走查结论：「壹座看板这个需求问题很大，交互也不好」「副驾应该能直接改看板内容」「现在的副驾
页面做得很不好，应该做成可配置的」，并指出同一诉求在**主壹座对话 / 萬星 / copilot「副驾」/ 智语**
四处重复出现。

代码取证坐实三处断点，而且它们**互不重叠**——修好任何一处，另两处仍让这块面不可用：

1. **副驾看不见板子（上下文断在 UI 状态）**。`CopilotDock` 把 `board=<line>` 放进 iframe URL
   （`web/src/components/CopilotDock.tsx:290`），`ChatPage` 把它读进 `useState`
   （`web/src/pages/ChatPage.tsx:44`）并只在上下文条里显示（`:333`）。同一 dock 还 postMessage
   了 `copilot_context`（`:208`/`:252`），而全仓**只有发送方没有接收方**——`ChatPage.tsx:74`
   只消费 `copilot_pack`。发出去的 prompt 只有 `{type:"prompt", text}`（`Composer.tsx:303`），
   服务端只读 `data.text`（`server/ws.js:507`）。
   **这违反现行规格**：`openspec/specs/web-chat-ui/spec.md` 的「副驾携带看板上下文」写着
   「后续回合 SHALL 携带看板标识、当前筛选与选中对象作为上下文」，而实现只兑现了同一条的
   后半句（对用户可见）。同一节里「副驾 MUST NOT 在无上下文时声称知道用户当前在看什么」
   ——今天上下文条恰恰是在声称。
   同时 `lib/action-registry.js` 里 **`RISK.read` 为零条**（20 条动作全是 write/cost/
   destructive/publish），**没有任何读工具能读取看板**。所以即便上下文送到了，副驾也够不着板子。
2. **板子本身没有可改的东西（看板没有视图层）**。`/boards/:line` 只有 `metrics`/`list`/
   `timeline` 三种块，`web/src/components/EChart.tsx:2` 自己写着 "not wired to any other
   surface"。块的集合由服务端适配器硬编码，**用户没有任何可持久化的「我的看板」**——
   可配的只有看板列表本身。因此「副驾改看板内容」今天无从下手：动作闸的 20 条动作全部指向
   后端对象（发版、可见性、暂停 agent、提交需求单），改不了板面。
3. **副驾的壳写死（可配置只有 1 bit）**。`CopilotDock.tsx:320` 尺寸常量定死，
   唯一可配的是 `localStorage["platform.copilotDock.maximized"]`。位置钉在左下、何时打开、
   默认用哪个助手都不可配。

另有一条**没写进规格的硬约束**：`switchAgentTo` 作用于整台 cell 的运行时不按每个副驾分开
（`server/agent-session.js:474`，`ctx.isStreaming` 是全局的）。dock 靠「开时记旧值、关时还原」
（`CopilotDock.tsx:294-306`）遮掩它。所以「每个面各用一个助手」今天做不到——这是
「可配置」的第一个真限制，必须先说清，不能假装解决。

**为什么是现在**：`dashboards/`（柏讯行业板）已经有 245 张真图与 `chart_bindings`
（可刷新、带出处、失败保留）两条成熟链，而壹座侧一片空白；`resources.js:89` 的
`CHART_FENCE` 已经把模型写的 `echarts` 块自动收进资源库并产出可刷新绑定。也就是说
「副驾在看板上加一张图」所需的**取数、抓取、刷新、失败保留全都已存在**，只缺「chart 块
类型」与「视图能引用资源 id」两小步。现在是把这两半接起来的窗口。

## What Changes

把副驾从「一个并排的第二个对话」改成**当前页面的工作台**（workbench）：它看得见你看的东西、
改得动你看的东西、它自己的形状也跟页面走。分四批落地，每批独立可验收。

**B1 上下文与只读手（先补规格欠账）**

- 看板上下文按萬星那条已验证的形状（`fd-wanxing/wanxing-web/src/chat-core.js:363` 的
  `contextPrefix()`）渲染成**显式的「非用户指令」前缀**，随每个回合送达模型。复用
  `server/skills.js:53` 的 `expandDocRefs` 缝（`@doc:` 已有先例，`server/ws.js:569`），
  不新增 prompt 形状。
- 新增**只读**的看板读取工具：副驾可读取当前板上各块的数据、当前视图、当前选中对象。
  按现行 `action-gate` 规格，副驾可见工具面仍只含读工具 + `propose_action`，**写工具永不进面**。
- `CopilotDock` 与 embed 之间的 `copilot_context` **补上接收方**（今天只有发送方）；
  看板切换时上下文条与模型上下文同步更新，而不是停在 mount 时那一帧。
- 清除上下文 MUST 同时清掉模型侧上下文，不只是隐藏那一条。

**B2 看板变成 catalog × view**

- 服务端适配器产出的块集合改名 **catalog**（候选集），新增**视图（view）**：`{blockId, tab,
  order, params}` 的有序列表。`/boards/:line` 渲染 = `view × catalog`。
- 视图持久化到既有 `user_preferences`（`db.js:73`，k/v，已有 `agent.preset`/
  `llm.effort.*` 在用），key 形如 `board.view.<line>`。**只做用户级**；角色级的升级条件写在
  代码注释里，不预先实现。
- 新增 **`chart` 块类型**：块只引用一个资源 id，渲染时读资源 `payload` 交给既有
  `chartOption()`（`packages/core/src/api/resources-api.ts:545`，资源页已在用同一个 helper）。
  **不新建任何数据通道**。
- 视图变更进动作闸，新增 `board.view.*` 动作族（`board.view.set` / `board.view.reset`），
  沿用既有 `propose → 行内确认 → board_changed → 看板重取` 链
  （`BoardsPage.tsx:147-160`，已有 e2e）。视图只影响「我自己所见」，天然可逆、无外部副作用，
  因此 `write` + 行内确认足够，不需要新风险等级。

**B3 副驾壳可配置**

- 每面一张 **copilot card**：`shell`（placement/size/pinned/defaultOpen）、`context`
  （宿主递交什么）、`tools`（默认预设 + 只读工具面）。解析链与 `layout-configuration` 同形
  （部署 → 角色 → 用户），但**不进 layout 的三容器闭集**。
- dock 从写死尺寸改为读 card；`localStorage` 那 1 bit 降级为「用户最后的手动覆盖」。

**B4 四面对齐（本仓只出契约）**

- 主对话 / dock / 智语三面在本仓实现 card 契约；**萬星在他仓**——本变更只写接口契约与
  待办占位（`fd-wanxing` 有独立 openspec、独立 loader 协议 `copilotHost`、独立发布节奏），
  不在本仓 tasks 里承诺其实现。

## Capabilities

### New Capabilities

- `copilot-workbench`：副驾的统一配置模型——**shell / context / tools 三轴**、每面一张 card、
  解析链（部署 → 角色 → 用户）、面清单（主对话、dock、智语、萬星占位），以及各轴的行为不变量
  （写工具永不进面、上下文非用户指令、清除即真清、cell 级预设的 known limit）。

### Modified Capabilities

- `line-boards`：「看板由声明式块组成」由适配器直出块改为 **catalog（候选集）× view（用户视图）**；
  新增 `chart` 块类型（引用资源 id、复用资源页渲染）；新增「副驾可提议视图变更且经动作闸」
  与「视图变更后看板自动刷新」；明示视图**只影响本人所见、不改后端对象**。
- `action-gate`：新增 `board.view.*` 动作族（`write` 档、行内确认）；重申不变式——副驾工具面
  仍只含读工具与 `propose_action`，视图动作同样只走提议通道，MUST NOT 直接调用写工具。
- `web-chat-ui`：把「副驾携带看板上下文」从「对用户可见」补齐为「**同时送达模型**」，
  并明确「清除」的语义与「上下文切换时同步」；新增副驾壳按 card 渲染（不再写死尺寸）；
  「副驾 MUST NOT 在无上下文时声称知道用户当前在看什么」在有上下文但未送达模型时同样适用。

## Impact

- **Code（本仓 paas）**
  - `server/skills.js`（上下文前缀缝，与 `expandDocRefs` 同址）、`server/ws.js`（prompt 组装）
  - 新增只读看板读取工具（与 `server/actions-mcp.js` 同族的 MCP 面）
  - `lib/board-adapters.js`（catalog 化，951 行）、`server/routes/boards.js`（view 合并与读写）
  - `lib/action-registry.js`（`board.view.*` 动作族）
  - `web/src/components/CopilotDock.tsx`、`web/src/pages/ChatPage.tsx`（`copilot_context` 接收方、
    上下文条与模型同步）、`web/src/pages/BoardsPage.tsx`（`view × catalog` 渲染、chart 块）
  - `db.js`（`user_preferences` 新 key，无库迁移）
  - 五语 locale（`copilot.*` / `board.view.*`）
- **APIs**
  - `GET /api/boards/:line` 返回值由 `{blocks}` 扩为 `{catalog, view, blocks}`（additive；
    老客户端读 `blocks` 不变）
  - 新增 `PUT /api/boards/:line/view`（或经动作闸执行器，二者择一在 design 定）
  - `GET /api/config` 增加 copilot cards（additive）
- **不碰**
  - `fd-wanxing`（只出契约，实体实现在他仓他变更）
  - `dashboards/`（柏讯行业板：需要 heatmap/candlestick/visualMap/dataZoom，壹座一个都没注册，
    是另一条独立的线；chart 块 v1 只消费「模型写的、走资源库的」图）
  - layout 的三容器闭集与网关 `x-forwarded-layout` 头形状（role-landing 变更已记录过其空文档
    短路的坑，本变更不碰）
  - dsh 会话模型（cell 级预设的 known limit 写进规格，不假装解决）

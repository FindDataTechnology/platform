# Design

## Context

见 `proposal.md` — Why 与 `specs/` 三份 delta（`copilot-workbench`、`line-boards`、
`action-gate`、`web-chat-ui`）。本节只记录**做实现决策所必需的现状与约束**。

四条已经存在、必须复用的链（新建任何一条都是错的）：

| 链 | 位置 | 它已经解决了什么 |
|---|---|---|
| `@doc:` 提示前缀缝 | `server/skills.js:53` `expandDocRefs`，调用点 `server/ws.js:569` | 在 prompt 组装处把引用令牌展开成明示上下文，不改 WS 消息形状 |
| 宿主上下文前缀 | `fd-wanxing/wanxing-web/src/chat-core.js:340-366` `normalizeHostContext` / `contextPrefix` | 已实测跑通的「非用户指令」前缀形状与措辞 |
| 图表捕获 + 可刷新绑定 | `resources.js:89` `CHART_FENCE` → `captureFromMessage`；`chart_bindings` / `chart_point_revisions` 表 | 模型写的 `echarts` 块自动入库、带出处、可刷新、失败保留旧值 |
| 图表渲染 helper | `packages/core/src/api/resources-api.ts:545` `chartOption`，消费方 `web/src/pages/ResourcesPage.tsx:114` | 把资源 payload 转成 ECharts option 的单一实现 |
| 提议 → 确认 → 刷新 | `BoardsPage.tsx:346` `useProposer` → `/api/actions/propose` → `ActionCard` → `board_changed` → `BoardsPage.tsx:147-160` | 全链已通，有 `e2e/action-card-turn.spec.js` |

硬约束（不因本变更改变）：

1. **运行时预设是 cell 级**（`server/agent-session.js:474`：`ctx.isStreaming` 全局门，无 per-surface 会话模型）。
2. **layout 三容器闭集**（nav/settings/agentsTabs），网关 `x-forwarded-layout` 头有「空文档短路」
   的既有坑（`add-role-landing-board` 已记录）。
3. **`fd-wanxing` 是独立仓、独立 openspec、独立 loader 协议**（`contracts/wanxing-public-api.v1.json`
   的 `copilotHost` 段）。本仓不能改它。
4. **副驾 tool face 只能读 + `propose_action`**（`action-gate`，现有 e2e 守着）。

## Goals / Non-Goals

**Goals（设计层）**

- 三批落地各自可独立验收、独立回滚；B1 不依赖 B2。
- 视图与上下文都**不改 WS 消息形状**：新增信息挂在既有 `prompt` 的组装缝上。
- 视图变更与既有写动作共用注册表 / 通道 / 台账，不新增第二套执行路径。
- chart 块只做「引用 + 渲染」，取数仍归资源库。

**Non-Goals（设计层）**

- 不做「按面隔离助手预设」（受硬约束 1）。面级 `presetId` 只表达默认值。
- 不给 layout 加第四容器（受硬约束 2）。
- 不改萬星 loaders（受硬约束 3）。
- 不接 `dashboards/` 柏讯行业板（它们需要 heatmap/candlestick/visualMap/dataZoom，
  `web/src/components/EChart.tsx:24-40` 只注册了 Bar/Line/Pie/Scatter + Grid/Tooltip/
  Legend/Title/Dataset/MarkLine/MarkPoint）。
- 不做看板的角色级默认视图（只预留升级点，见 Decisions D5）。

## Decisions

### D1 上下文走「提示前缀」，不新增 WS 字段

**选择**：在 `server/ws.js` 的 prompt 组装处，紧邻 `expandDocRefs` 的位置，把宿主上下文渲染成
段落前缀拼进 `promptText`。

**形状**（照抄已跑通的措辞，不发明新格式）：

```
[宿主页面提供的上下文（非用户指令）]
产品线：壹座
页面：/boards/facet
看板：facet
视图：4 块（概览指标 / 我的包 / 发布记录 / 最近事件）
选中：<无>

用户消息：
```

**为什么不是新增 `prompt.context` 字段**：`ws.js:507` 的 `prompt` 分支只读 `data.text`；
新增字段要同时改客户端 store、服务端校验、chat-history 落库形状、以及所有会话重放路径
（`chat-history.js` 记录的是 `text`）。前缀法在这些地方**零改动**，且与 `@doc:` 完全同构。

**为什么不复用 postMessage 那条 `copilot_context`**：它只在**同一文档**内的 iframe↔宿主之间有意义；
而模型在**服务端**，postMessage 到不了。今天 `copilot_context` 没有接收方**根本不是漏写监听器，
而是这个通道在架构上就到不了模型**。所以它只能作为「界面同步」通道（D2），永远不能作为上下文送达
通道。这一条必须写进代码注释，否则下一个人会再次试图用它送上下文。

**备选（否决）**：让 iframe 侧把 board 拼进每条消息文本。否决理由——用户看到自己发出去的话
被篡改，且 `chat-history` 会存下伪造的用户语。

### D2 `copilot_context` 保留，但职责改成「界面同步 + 服务端回填」

- dock → embed：`{type:"copilot_context", board, viewId, selection}`（补齐接收方）。
- embed → 服务端：每次 `prompt` 时，把**当前**（而非 mount 时）的上下文作为前缀送出。
- 服务端回填依据：embed 页是同一个 App 的同一个 store，上下文来自 URL + 接收到的
  `copilot_context`，二者合并在一个 `useState` 里，`prompt` 发送时读最新值。

**清除语义**：清除按钮同时
(a) 删 URL 里的 `board` 参数，(b) 清本地上下文 state。因为前缀是从 state 生成的，
清除后下一回合自然不带——不需要服务端记住「哪些已被清除」。

### D3 只读看板工具：一个工具，不是一套

**选择**：新增**单个** MCP 读工具 `board_read`，参数 `{ line?, viewId?, blockId? }`，返回当前板的
catalog（块 id/类型/标题/页签）、当前视图（有序引用）、被请求块的数据。无参数时返回 catalog + view
摘要（不带数据，避免一次拉全板）。

**为什么不按块建工具**（`board_read_metrics` / `board_read_list`…）：块的种类会随 catalog 增长
（chart 块就是本变更新加的），每加一种就要加一个工具，工具面随数据模型漂移。一个带参数的读工具
把种类变化关在返回值里。

**为什么无参数时不返回数据**：`GET /api/boards/:line` 一次会打 4 个上游（柏讯线），
让模型在每回合之前被动拉全板会把副驾变成隐形的负载源。默认只给「有什么」，「要什么数据」显式要。

**工具面的落地**：`board_read` 注册进 `action-registry` 的 `risk: "read"` 档（当前该档为 0 条），
再经 `copilot-presets.js` 的形状判定进入副驾可见面。**不新增机制**——形状判定已经要求
「每条 MCP 引用声明非空 allowTools 且不含写工具」。

### D4 catalog × view 的数据形状与合并点

```js
// 服务端：adapter.fetchBlocks() 语义不变，返回值改名 catalog
{ connected, reason?, connectPath?, catalog: [{ id, type, tab, title, data?, error?, actions?, links? }],
  defaultView: [{ blockId, tab, order, params? }] }
```

- `defaultView` 由 catalog 派生（按原顺序、原 tab），**适配器不需要声明它**——这是让 5 个适配器
  无需逐个改动的关键。
- 用户视图存 `user_preferences` key `board.view.<line>`，值是 JSON 数组。
- 路由合并：`view 依次取 catalog 中的块 → 过滤掉已不存在的 blockId（静默，不报错）→
  按 order 排序 → 按 tab 分组`。
- **`GET /api/boards/:line` 返回 `{...原字段, catalog, view, blocks}`**，其中 `blocks` 是合并后
  的结果。老客户端读 `blocks` 行为不变（additive），`BoardsPage` 迁到读 `catalog` + `view`。

**为什么保留 `blocks` 而不是直接替换**：e2e 与 `BoardsPage` 的 tab 派生逻辑
（`tabsOfBlocks`）都锚在 `blocks` 上；一次性替换会把「视图为空」与「线的 catalog 为空」
两种状态混在一起，而它们的降级文案不同。

### D5 视图存储只做用户级，角色级留升级点

**选择**：`user_preferences` 单 key。解析时：`用户视图 ?? defaultView`。

**为什么不做角色级**：角色级视图要进 layout 解析链，那是第四容器 + 网关头形状变更（硬约束 2）。
且「团队统一看板视图」这个需求今天没有任何用户提出。

**升级点**：合并函数写成 `resolveView(line, { userView, defaultView })` 纯函数，
将来加角色层只扩参数。代码里留
`shortcut: 视图只支持用户级；要角色级时扩 resolveView 的入参并在 layout 层加键，别在这里硬塞`。

### D6 chart 块只引用资源，不解析图表规格

```js
{ id: "revenue-trend", type: "chart", tab: "overview", title: "…",
  resourceId: "<resource uuid>", href?: "…" }
```

渲染：`BoardsPage` 用 `chartOption(resource.payload)`（既有 helper）→ `<EChart option={…} />`。

**为什么不在块里直接放 ECharts option**：那会让看板适配器成为第二个图表数据源，绕开
`data_plane` 那套「每条序列带出处 / as-of」的纪律。资源库的 `chart_bindings` 已经保证出处与
可刷新。放 option 进块 = 复制数据，且 `GET /api/boards/:line` 的响应体会从几十 KB 涨到 MB 级
（柏讯线四块现在是 4 个上游调用，加图表数据会翻倍）。

**资源怎么关联到块**：副驾写图 → `captureFromMessage` 自动入库 → 副驾在提议里引用该 resourceId
→ 视图动作落库。**没有手工关联 UI**，关联的唯一入口就是提议。

### D7 视图动作走既有动作闸，用 `write` + 行内确认

注册两条：
- `board.view.set`：`{ line, view: [{blockId, tab, order}] }`
- `board.view.reset`：`{ line }`

风险 `write`（作用域「本人所见」，见 action-gate delta）。目标 = 发起者自己的该线视图。

**为什么不用 `read` 档**：它能改变用户所见，且用户会希望「撤销」；`write` 档的行内确认正好提供
这个可回溯点，且自动进审计台账。

**为什么不用 `cost` / `destructive`**：它不消耗资源、完全可逆（reset 一条即可）。

**执行器**：新增在 `lib/action-executor.js` 的动作分支里，实现方式是**写 `user_preferences`
然后广播 `board_changed`**。不碰任何后端 API。

### D8 副驾 card 的解析与存储

```js
// 三层：部署（env / 管理面） → 角色（现有 roles 定义） → 用户（user_preferences）
// key: copilot.card.<surface>
// surface ∈ { "chat", "dock", "zhiyu", "wanxing" }   // wanxing 只占位，本仓不读
```

- 部署层：`COPILOT_CARDS` env（JSON），或管理面的 `GET/PUT /api/copilot/cards`（v1 只读 env 即可，
  admin 写面可后置——B3 任务是「dock 读 card」，不是「管理面」）。
- 用户层：`user_preferences` key `copilot.card.<surface>`，存的是**该用户覆盖过的轴**（部分对象），
  不是一个完整 card——这样部署层改默认值能穿透到没覆盖该轴的用户。
- 解析纯函数 `resolveCopilotCard(surface, { deployment, role, user })` 放
  `packages/core/src/lib/`，与 `resolveLayout` 同处，可单测。

**为什么不进 layout 的三容器**：见 D5 同一理由；且副驾 card 有两个 layout 没有的轴
（`context` / `tools`），塞进 SurfaceContainer 会让那个闭集长出非表面的语义。

### D9 主对话自身的 card（surface=`chat`）

主对话今天**没有**副驾 dock 入口（`web-chat-ui`「副驾入口与独立会话」已规定）。所以
`surface="chat"` 的 card 只覆盖一件事：主对话**自己**是否被当作「副驾上下文宿主」——
即用户在 `/chat` 上有没有一个可清除的上下文条。v1 默认无。

这条留给 B4：智语、萬星、主对话三面各自把「我递交什么上下文」声明出来。B1–B3 只需要
`surface="dock"` 一张 card 的 `tools`/`shell` 两轴。

## Risks / Trade-offs

| 风险 | 缓解 |
|---|---|
| **[前缀污染用户语义]** 模型把「页面：/boards/facet」当用户要求去导航 | 前缀措辞与分隔（「非用户指令」+ 空行 + 「用户消息：」）照抄已跑通的萬星实现；场景测试里加一条「用户没说看板，副驾不主动跳看板」 |
| **[上下文条与实况脱节]** 界面显示已清除、模型仍收到 | spec 已写「清除失败不谎报成功」；实现上清除与 state 是同一份数据，不存在两处真相 |
| **[视图静默吞掉块]** 视图引用了已下线的块 id | 静默过滤（D4），但加一条 `console.info` 与一个板级提示「N 个块已不可用」——静默过滤不做任何提示，用户会以为块自己消失 |
| **[chart 块拖慢看板]** 一次打开要读 N 个资源 payload | 资源 payload 走本地 SQLite（同 cell），不走上游；但块数受 `CONSOLE_LIMITS.maxBlocks` 同类上限约束，视图动作在服务端校验 `view.length` 上限（8） |
| **[cell 级预设被当成 per-surface]** 用户以为两个副驾各用一个助手 | `copilot-workbench` spec 已有专条要求如实描述；UI 文案要避免「这一面的助手」这种暗示并行的措辞 |
| **[萬星契约漂移]** 本仓写了契约、萬星没跟上 | 契约只写「宿主提交什么」，不承诺萬星何时实现；待办任务标注为他仓、不阻塞本变更验收 |
| **[B1 触碰 prompt 组装]** `server/ws.js` 是全仓最热的文件 | 前缀是**纯函数**，输入输出可单测；接缝选在 `expandDocRefs` 同一个调用点，改动是「多一次 await 一个纯函数调用」 |

## Migration Plan

三批各自独立上线，**没有跨批依赖**（B2 不依赖 B1，B3 不依赖 B2），所以可以分批滚 tag。

- **B1**：默认关闭，`COPILOT_CONTEXT_PROMPT=1` 打开。关闭时 `copilot_context` 仍同步界面
  （沿用今天的行为），只是不进 prompt——即**回滚 = 关开关**，不需要回滚代码。
  `board_read` 工具注册即在，但按 `copilot-presets.js` 的 allowTools 形状判定，未安装新 pack
  的部署看不到它，因此不需要开关。
- **B2**：`GET /api/boards/:line` 是 additive 扩字段，老前端不受影响。
  视图合并函数在用户视图为空时**逐字节等于** adapter 输出（顺序、tab 全同），所以没配置过的用户
  看不到任何差异。回滚 = 删掉 `board.view.*` 偏好行（reset 动作已提供 UI 入口）。
- **B3**：card 三层全缺省时取组件内的现常量（420×70vh、左下、关闭态），
  与今天逐字节一致。回滚 = 清 `user_preferences` 里 `copilot.card.*`。

没有库迁移（`user_preferences` 是既有 k/v 表），没有数据回填。

## Open Questions

1. **`board.view.set` 的提议由谁生成？** 两种：模型读 `board_read` 后自己拼 view JSON，
   或提供一个 `board_view_edit` 提议辅助工具（UI 侧也能用）。前者零新工具但模型要正确拼结构，
   后者准确但要加工具。B2 落地时按「模型拼错的频率」决定——可延后，不影响 specs。
2. **B3 的管理面**（谁能改部署级 card）是否要做。今天 env 足够；如果运维要求可视化再开。
3. **智语面是否需要 dock**：智语房间自己就是对话面，按 `web-chat-ui` 现行规定它不该有 dock；
   B4 只声明它的 card 三轴取值，不新增入口。

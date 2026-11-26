# Design

## Context

见 `proposal.md` 的 Why。以下是塑造方案的当前事实（均在仓内核实）：

- **看板是既有读面的投影**：`server/routes/flows.js` 的 `GET /board` 返回 `{flows, cards, queueDepth, admissionRefusal}`；列的归属由客户端 `web/src/lib/flow-board.ts::columnOf` 决定，服务端不判定列。这条纪律不变。
- **卡片自带会话**：`POST /api/flows/:flowId/cards` 建卡时写入 `sessionId: task-<id>`（`flows.js:227`），执行时 `server/cron-runner.js` 把提问与回答 `recordMessage` 进该会话（1417/1437 a2a、1728 persona、2142/2305 cluster）。
- **任务会话不入侧栏**：`db.js:1995` 的 `AUTOMATED_SESSION_PREFIXES = ["cron-", "task-"]`，会话列表默认按前缀排除（`slim-session-list-feed`）。
- **但任务会话没有归属**：上面四处 `recordMessage` 调用都**没有**传 `ownerUser`（全仓只有 `server/fleet-digest.js:98` 传了）。而 `chat-history.js::accessSession` 对 `owner IS NULL` 的行在鉴权开启时只放行 admin。**结论：鉴权开启的托管部署里，一张卡的执行会话连卡主本人都打不开**（`GET /api/chat-history/sessions/task-<id>` → 403）。这一条直接决定抽屉的读取路径。
- **卡片上有站点归属**：`FlowAttribution` 含 `flowId` / `stationId`；退卡回第一站时 `stationId` 为 `null`（`flows.js:374`），这是「未归属站点」行的真实来源。
- **实时事件已存在**：`task-engine.js` 广播 `cron_fired` / `cron_status` / `cron_completed`，`packages/core` 的 `useCronStore` 已经消费它们；`FleetsPage.tsx:562` 用「cron store 版本号变化 → 重读」作为刷新触发器，是本仓既有范式。
- **导航计数被测试钉住**：`scripts/test-nav-inbox.mjs:49-54` 断言 `nav.length === 14`、`browserNav.length === 13`。改注册表必须同步改它。

## Goals / Non-Goals

**Goals:**

- `/flows` 从「URL 才能到的孤儿面」变成「侧栏可达、能长出卡片、能看对话、能按站点分泳道」的工作面。
- 读面按归属收口，堵住 `GET /board` 的全量返回。
- 泳道与抽屉都**不新增卡片状态**：板面仍是既有读面的纯投影。

**Non-Goals:**

- 不做聊天/IM 集成（Mattermost、智语空间）。卡与线程的缝合不在本次范围内。
- 不做拖拽。`task-flow-board` 已规定拖拽只是手势、不是第五个动词；本次不做手势层。
- 不把任务会话放回侧栏会话列表。`slim-session-list-feed` 的排除是有意的，绕过它会让忙碌部署的侧栏被自动化行淹没。
- 不做流程的可视化编辑器（节点画布）。本次只做「声明一条最小流程 + 建卡」的表单。
- 不修 `cron-runner` 未给任务会话盖归属这件事本身（见 Decisions D3 的取舍）。

## Decisions

### D1. 泳道行键 = `(flowId, stationId)`，不是团队/岗位/owner

**选择**：行键取 `flowId + stationId`，显示为「流程名 · 站点名」。

**理由**：
1. **零新字段**。`stationId` 每张卡都有（`stampAcceptance` 写入），不加任何引擎字段、不加任何迁移。
2. **卡片可以来自不同流程**。只看 `stationId` 会把「流程甲·起草」与「流程乙·起草」并成一行——那是静默合并两个不同对象，正是 `agent-run-board` 反复防的形态。因此行键必须带 `flowId`。
3. **站点在 spec 里就是「谁负责这一段」**：`task-flow/spec.md` 规定站点声明「标识、展示名、承接者与验收判据」。它不是展示分组，是工作职能，所以泳道行回答的是「现在是哪个环节堵着」。

**考虑过并否掉的**：
- **团队/舰队**：卡片记录上没有 `fleetId`，要加字段 + 迁移 + 回填，且既有卡片一律空值。成本远大于收益。
- **owner**：auth-off 部署下全员是 `owner@local`，泳道退化成一条；auth-on 下它回答的是「谁」，已经由 D2 的读面过滤回答了，泳道再按它分行等于把板子切成一人一份，而不是看流程堵点。
- **产品线**：卡片与产品线之间没有声明关系，只能靠名称猜。

**未归属站点行**：`flowId` 存在而 `stationId` 为 `null`（退卡回第一站）的卡片进一条显式「未归属站点」行。它不是「读不到的卡」，是「已回到待安排但流程仍记得」的卡——两件事都真，所以单列而非丢弃。

### D2. 归属过滤放在服务端，且不解释的缺席要报数

**选择**：`GET /board` 按 `flow.owner` 过滤卡；`admin` 全见；`authEnabled === false` 时不过滤（单用户契约）。响应新增一个机器可读字段 `unscoped`（无归属卡片的条数），页面在底部如实呈现「另有 N 张无归属卡片未显示」。

**理由**：归属是授权事实，必须在服务端生效——客户端过滤意味着数据已经过线，那是最容易被误判为「只是没显示」的泄漏形态。单用户部署必须保持全量，否则桌面/本地用打开就是空板（本仓 `auth` 的既有契约）。

**为什么报 `unscoped`**：`owner-inbox.js:510` 的纪律是「无归属的卡不属于任何人，不得泄漏」。但照搬那句话到板面会发生另一件坏事情——升级后板子突然少几张卡，而页面上一个字都不说。`agent-run-board` 的规则是「差额与成因 SHALL 写进出处行」。所以：不泄漏内容，但把缺口的**数量**说清楚。

**考虑过并否掉的**：把 `owner` 缺省成「部署所有者」（`SESSION_LEGACY_OWNER` 那套）。那是给历史数据一次性认领用的，不是读面的运行时兜底；读面替人认领会把「部署级无主」说成「某人所有」。

### D3. 卡片对话走流转面自己的读端点，不走会话 REST

**选择**：新增 `GET /api/flows/cards/:taskId/transcript`，服务端 `chatHistory.getSession(record.sessionId)` 后返回消息数组；授权按**卡片归属**判（与 D2 同一套），不看会话归属。

**理由**（这是本次设计里最不显然的一条）：
- 直接复用 `GET /api/chat-history/sessions/task-<id>` 在**鉴权开启时对卡主返回 403**：任务会话行的 `owner` 为 NULL（`cron-runner` 从不传 `ownerUser`），而 `accessSession` 对 NULL-owner 行只放行 admin。也就是说，看起来最自然的实现路径在托管部署上是坏的，且本地测（auth-off）完全测不出来。
- 走会话 REST 还会把「任务会话是否该出现在对话里」这个问题重新打开。它不该出现（`slim-session-list-feed`），而按 id 直取又要求它有归属——两件事本身就在拉扯。

**拼接规范**：端点只读，返回 `{ sessionId, exists, messages: [{role, content}], readError? }`。
- 卡片从未派发/从未执行 → `exists: false`（页面呈现「尚无对话」，不是错误态）。
- 读取出错 → `readError` 带原因，卡片其余部分不受影响。
- 该端点 MUST NOT 成为写入口。

**考虑过并否掉的**：
- 给 `cron-runner` 的四处 `recordMessage` 补 `ownerUser: job.flow?.owner`。技术上可行且能顺带修好「卡主在对话里打开自己的卡会话」。但会话归属是**写一次**的事实（`stampSessionOwner` 只在 `owner IS NULL` 时写），而一张卡可以在交接后归属不同人；把「谁打开过这张卡」写死进会话归属，会让后续交接出现「卡归了 A，会话仍归 B」的错位。会话归属该由会话自己回答，卡的可读性该由卡回答。
- 无水印的「在对话中打开」深链。auth-off 下能用，auth-on 下 403，是个「本地好、线上坏」的入口。v1 不做。

### D4. 导航落在「运行」族、机器与 Fleet 之间

**选择**：`NAV_SURFACES` 在 `machines` 之后、`fleet` 之前插入 `flows`；`NAV_FAMILIES.run.slugs` 改为 `["fleets", "machines", "flows", "fleet"]`。

**理由**：`run` 族现在讲的是「组织（fleets）→ 配对设备（machines）→ 本机运行时（fleet）」三层。「流转」是同一层里的**工作排布面**——谁在做什么、堵在哪一站——与设备层并列而不与配置层并列。放 `build` 族会把它错读成「造东西的地方」，放独立项会打散「四个族 + 三个独立项」的既有形状。

**代价**：`app-navigation` 的 canonical 计数从 13/14 变成 14/15，`test-nav-inbox.mjs` 与可能的 e2e 断言要同步。这是这次唯一的「既有约定被改动」处，必须一起改，不能只改代码。

### D5. 实时刷新复用 cron store 版本号，不新开轮询

**选择**：`FlowBoardPage` 订阅 `useCronStore` 的任务版本串（`id:state:paused` 拼接），版本变化即重读 `/board`，节流 ≥2s。

**理由**：`FleetsPage.tsx:562-570` 已经把这套写成范式并留了注释：cron store 在每次 `cron_status`/`cron_completed` 广播时更新，盯它就能刷新任何依赖任务状态的读面。板面现在只在挂载时读一次，派单后要手动刷新——这不是新能力，是漏接既有通道。

**考虑过并否掉的**：`setInterval` 轮询（多个 cell 各自轮询，且会与既有 WS 通道重复）；给板面单开一个 WS 事件（等于在 `cron_status` 之外再造一份「卡变了」的通知，两份会漂移）。

### D6. 建卡/声明流程用一个对话框，先流程后卡片

**选择**：`/flows` 顶部一个「新建」按钮：
- 当前零条流程 → 表单声明一条最小流程：流程名（slug 自动从名字派生、可改）+ 首站展示名 + 承接者（`persona` 走 `/api/agent/presets` 选择器，其余 kind 为自由文本）+ 可选验收判据（先支持 `artifact-exists` / `command-succeeds` / `output-contains` 三种机器判据，够了再加 judge 档）。
- 已有流程 → 选流程 + 选站点 + 填卡片正文 → 建卡（**不派单**）。
- 两条路都直接把服务端返回的结构化校验错误（`flow_invalid.issues[]`）原样列在表单里。

**理由**：proposal 已定「不补入口则本变更上线后仍是空板」。表单是使板子长卡的最小真实路径；而 `validateFlowDeclaration` 的结构化报错本来就是给人读的（它逐字段指名合法取值），直接呈现比另写一套文案更诚实。

**考虑过并否掉的**：
- JSON 粘贴框（更小，但把「声明」这件事降级成手写配置，且用户要自己知道站点数组的形状）。
- 节点画布编辑器（范围爆炸，且 `task-flow` 明确规定「不规定界面长什么样」）。

### D7. 抽屉用既有 Dialog 原语，不做新 Sheet

**选择**：复用 `web/src/components/ui/dialog.tsx`，内容为：卡片标题/状态/站点、执行对话（来自 D3 端点）、四个动词按钮（复用页面既有的 dispatch/accept/return 回调）。

**理由**：`ui/` 下只有 `dialog.tsx` 没有 sheet/drawer 原语；`InspectorDrawer.tsx` 是舰队专用、带五页签与舰队 store 依赖，抽象成通用件会是「为了一个调用方造框架」。`dialog.tsx` 已支持受控开关与焦点管理，够用。

## Risks / Trade-offs

- **[改导航计数会打破既有断言]** → 同步更新 `scripts/test-nav-inbox.mjs`（14/13 → 15/14）与任何 e2e 计数断言；把「计数变了」写进 tasks 的第一项，避免只改产品不改测试。
- **[归属过滤上线后板面突然少卡]** → 响应的 `unscoped` 计数保证缺席可解释；上线前用 `SELECT count(*) FROM tasks WHERE flow.owner IS NULL` 的口径（经 `engine.listTasks()`）先量一次，量出来再决定要不要先回填。**这是发布前必须先跑的一次测量，不是可选项。**
- **[auth-off 下测不出 403]** → D3 的端点在 auth-off 下与「直接读会话」同结果，所以单测必须显式构造 `authEnabled: true` + `owner IS NULL` 的会话，断言「卡主可读、他人 403」。否则这个设计里最重要的那条约束永远没被测过。
- **[泳道行太多]** → 流程站点多、卡片少时会出现大量单卡行。缓解：空站点行不渲染（只渲染「有卡的站点」+「未归属站点」行）；不显示空行不是省略，因为表头已给出流程与站点全集。
- **[D6 的 persona 选择器依赖 `getAgentPresets`]** → 该读取面在 dsh 未就绪时不可用（`ws.js:887` 有 `ctx.ready.dsh` 守卫）。缓解：选择器失败时降级为自由文本输入，并在表单内说明原因；不因此阻断建卡。

## Migration Plan

1. 无数据库迁移：不新增表、不新增列，泳道与抽屉都是读面。
2. 发布顺序无耦合：导航、归属过滤、刷新、抽屉、泳道、建卡六项都可独立上线，但建议按此顺序（先让板子能被到达，再让它安全，再让它活着）。
3. 回滚：全部为前端 + 一个路由读面的改动，回滚 `surfaces.ts` 的注册表项即可让 `/flows` 回到「URL-only」，其余改动不影响既有面。归属过滤单独回滚时，`unscoped` 字段留空即退回全量返回。
4. 上线后对账：打开 `/flows`，确认①侧栏可见②板面卡片数与引擎 `listTasks()` 的 flow 卡片数之差等于 `unscoped`③点一张已执行的卡能看到对话。

## Open Questions

- 站点承接者的验收判据是否需要 `llm-judged` 档？本次先不给，因为每次 judge 是一次模型调用（`JUDGE_ASSERTION_CAP` 已有上限）；等真有人要写判据再加，不动本次结构。
- 泳道/单轴的切换是否要按用户持久化？先在组件内记住（`localStorage`），若多端需求出现再进用户偏好层。

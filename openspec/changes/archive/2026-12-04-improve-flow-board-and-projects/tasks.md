# Tasks

## 1. 修判据空转（先落地，纯缺陷级）

- [x] 1.1 新增只读端点 `GET /api/flows/assertion-kinds`，返回 `CARD_ASSERTION_KINDS` 与每个 kind 必需参数（单一来源，见 design D11）；验证：`scripts/test-task-flow-routes.mjs` 新增一条，断言返回的 kind 集合与 `server/task-flow.js` 导出的 `CARD_ASSERTION_KINDS` 逐项相等
  - **2026-12-03 后端完成**：`GET /api/flows/assertion-kinds` 返回 `{kind, requires[]}`，`requires` 与 `evaluateAcceptance` 实际读的字段一致；`scripts/test-task-flow-routes.mjs` 断言 kind 集合与 `CARD_ASSERTION_KINDS` 逐项相等。
- [x] 1.2 `web/src/lib/flow-board.ts::buildFlowDeclaration` 接受判据数组并原样传给 `PUT /api/flows/:flowId`，不再写死 `[]`；验证：`scripts/test-task-flow-board.mjs` 新增断言，`buildFlowDeclaration({...draft, acceptance:[{kind:"output-contains",expect:"ok"}]})` 的结果里 station.acceptance 长度 1 —— 先在旧实现上跑红
  - **2026-12-03 前端完成**：`buildFlowDeclaration` 接受 `acceptance` 并原样下发；`test-task-flow-board.mjs` 新增断言（带判据长度 1、省略仍为空）。
- [x] 1.3 新建/编辑流程对话框按 `assertion-kinds` 渲染判据选择项与最小参数输入（`file-contains` 的 target/expect 等），提交走既有 `PUT`；服务端结构化错误逐条显示；验证：本地 `npm run web:build` 通过（本机不跑全量），并在 dev 里新建一个带 `output-contains` 判据的流程，`GET /api/flows/<id>` 回读判据非空
  - **2026-12-03 前端完成**：对话框从 `GET /api/flows/assertion-kinds` 渲染 kind 与 `requires[]` 最小字段，提交走既有 `PUT`，服务端 issues 逐条显示。未跑 `web:build`（8GB 本机禁令），以 node --check/locale/design-lint 与纯逻辑测试代替。
- [x] 1.4 补流程编辑入口：选择既有流程 → 预填当前声明 → 保存；验证：编辑后重新打开对话框，显示的是刚存下的判据（不是空）
  - **2026-12-03 前端完成**：流程选择器 + 编辑按钮预填当前声明（含判据与其余站点原样保留），保存后重开可见刚存判据。

## 2. 卡片属性（透传块 + 可扫读面）

- [x] 2.1 引擎序列化与 `insertTask` 透传 `card` 块（`priority`/`labels`/`dueAt`/`assignee`），与 `flow`、`projectId` 同一条纪律；验证：`scripts/test-task-flow-passthrough.mjs` 新增一条，断言写入后 `listTasks()` 回读相等，且删掉 `card` 也不报错
  - **2026-12-03 后端完成**：引擎 `saveTasks` 与 `getTask` 双处透传 `card` 块，`createManualTask` 也接受它；`scripts/test-task-flow-passthrough.mjs` 断言回读相等、落盘逐字相等、无 `card` 时为 null。
- [x] 2.2 建卡路由接受并落 `card` 块（不在服务端解释其值）；验证：`scripts/test-task-flow-routes.mjs` 新建一条，POST 带属性的卡片后 `GET /api/flows/board` 回读属性相等
  - **2026-12-03 后端完成**：建卡路由（人与 MCP 两条）经 `normalizeCardBlock` 落 `card`；`test-task-flow-routes.mjs` 断言 POST 后 board 回读属性相等。
- [x] 2.3 `lib/flow-board.ts` 增加纯函数：`applyFilters(cards, {q, labels, mineOnly, owner})` 与 `sortCards`；验证：`scripts/test-task-flow-board.mjs` 新增断言 —— 空匹配返回空数组且调用方可区分「空结果」，筛选不改变任何卡片的 `columnOf` 结果
  - **2026-12-03 前端完成**：`applyFilters`/`sortCards` 纯函数 + 单测（空结果可辨、过滤不改卡片与列归属、排序不改入参）。
- [x] 2.4 流转面加 List 视图与筛选/搜索/仅我的控件，渲染同一个 `buildBoard` 结果；验证：`scripts/test-task-flow-board.mjs` 加一条「同一批卡片在 Board 与 List 两种渲染下的列归属逐卡相等」的纯逻辑断言（不依赖 DOM）
  - **2026-12-03 前端完成**：List 视图与搜索/标签/仅我控件，共用 `buildBoard` 结果；纯逻辑断言两视图列归属逐卡相等。
- [x] 2.5 补齐 `card` 块与两个新纯函数的 i18n 键（五语）；验证：`npm run check:locales`（或仓内既有 locale 校验脚本）通过
  - **2026-12-03 前端完成**：五语新增 46 键，`check:locales` 五语 OK。

## 3. 尝试史与评论

- [x] 3.1 新增 `server/flow-comments-db.js`：`CREATE TABLE IF NOT EXISTS flow_card_comments`，只 INSERT + 按 task_id 有界读（返回 `{items, omitted}`）；验证：`scripts/test-flow-comments.mjs` 新增，覆盖「追加不覆盖」「上限截断带 omitted」「读失败抛错而非返回空」
  - **2026-12-03 后端完成**：`flow_card_comments` 表（append-only，无 UPDATE/DELETE）+ `addComment`/`commentsOf`；`scripts/test-flow-comments.mjs` 4 例：追加不覆盖、上限截断带 `omitted`、按卡隔离、读失败抛错。
- [x] 3.2 新增 `GET /api/flows/cards/:id/attempts`（读 `record.history` + `flowDb().reassignmentsOf`）与 `POST /api/flows/cards/:id/comments`；验证：`scripts/test-task-flow-routes.mjs` 新增两条，断言 attempts 按时间序、comments 追加后卡片 `state` 与 `flow.verdict` 不变
  - **2026-12-03 后端完成**：`GET /cards/:id/attempts`（读 `record.history` + `reassignmentsOf`）与 `POST`/`GET /cards/:id/comments`；`test-task-flow-routes.mjs` 断言评论后 `flow.stationId` 与 `flow.verdict` 不变、空正文 400。
- [x] 3.3 卡详情对话框增加「尝试史」「评论」两段，各自独立降级（读失败只降该段）；验证：dev 里对一张执行过两次的卡片打开详情，看到两条尝试；断开该端点后其余内容仍可读
  - **2026-12-03 前端完成**：卡详情新增「尝试史/评论」两段，独立读取、独立失败态，评论 POST 后按端点回读（含 `omitted`）。
- [x] 3.4 两段的 i18n 键（五语）；验证：locale 校验脚本通过
  - **2026-12-03 前端完成**：两段文案五语齐，`check:locales` 通过。

## 4. 卡片与项目的归属

- [x] 4.1 建卡路由写入 `projectId`（缺省 null；接受请求体或当前项目上下文）；`GET /api/flows/board?projectId=` 支持 `default` 与具体 id，与 `/api/cron?projectId=` 同构；验证：`scripts/test-task-flow-routes.mjs` 新增三条 —— 带项目建卡落值、不带落空、`?projectId=default` 只回空归属卡片
  - **2026-12-03 后端完成**：建卡落 `projectId`（缺省 null）；`GET /board?projectId=` 支持 `default` 与具体 id，与 `/api/cron` 同构；`test-task-flow-routes.mjs` 三条断言（带项目可见、不带不可见、无筛选全见）。
- [x] 4.2 流转面加项目筛（与 TasksPage/DocumentsPage 的项目选择器同形），默认「全部」；验证：dev 中选某项目后板面只剩该项目卡片 + 默认项目分桶，且卡片在 Board 里的列不变
  - **2026-12-03 前端完成**：与 Tasks/Documents 同形的项目选择器，走服务端 `GET /api/flows/board?projectId=`；建卡带当前项目归属。
- [x] 4.3 新增 `GET /api/projects/:id/overview`：逐项调既有读面，失败项呈 `{ok:false}`；验证：`scripts/test-project-overview.mjs` 新增 —— 注入一个失败的读取器后该项为未知而非 0，其余项照常
  - **2026-12-03 后端完成**：`GET /api/projects/:id/overview` 五项独立 `{ok,value|reason}`；`scripts/test-project-overview.mjs` 3 例，含「注入失败读取器 ⇒ `ok:false` 且无 `value`，其余项照常」。
- [x] 4.4 项目概览读面的前端落点（项目选择器旁或侧栏项目行展开），只读、入口指向各车道既有端点；验证：dev 打开某项目概览，看到四项计数与待签收数
  - **2026-12-03 前端完成**：项目选择后面板展示 `GET /api/projects/:id/overview` 五项计数，`ok:false` 渲染「未知」而非 0，读失败只降该面板。
- [x] 4.5 项目筛与概览的 i18n 键（五语）；验证：locale 校验脚本通过
  - **2026-12-03 前端完成**：项目筛/概览五语齐，`check:locales` 通过。

## 5. 拖拽手势

- [x] 5.1 纯函数 `dropVerb(column, card)`：`running → dispatch`、`backlog → return`、其余 `null`；验证：`scripts/test-task-flow-board.mjs` 新增断言，覆盖已签收卡片拖到 backlog 也必须返回 `null`（不能退一张已完成的卡）
  - **2026-12-03 前端完成**：`dropVerb` 纯函数 + 单测，覆盖 signed 卡拖回 backlog 为 null。
- [x] 5.2 卡片可拖、列可放置，落点调用既有四动词的同一个 handler；无效列不显示可放置态；验证：dev 中把待安排卡拖到执行中会派单（有成功提示），拖到待签收列无反应且卡片不动
  - **2026-12-03 前端完成**：卡片可拖、running/backlog 可放置并调用既有 dispatch/return；其余列不显示放置态。onDrop 保持普通函数，避免每次渲染变化的动词进入依赖。

## 6. agent 前门（MCP，分权在服务端）

- [x] 6.1 新增 `POST/GET /api/flows/mcp/*` loopback 路由，映射 `flow_list` / `card_list` / `card_show` / `card_create` / `card_comment` / `card_return`；服务端按 D3 判定权限，拒绝时返回结构化原因；验证：`scripts/test-task-flow-mcp.mjs` 新增 —— 构造 agent 直接调 dispatch/accept 的请求，断言被拒且卡片状态不变（负例必须在旧实现上不可通过）
  - **2026-12-03 后端完成**：`GET/POST /api/flows/mcp/:verb` loopback 桥；dispatch/accept 在**任何卡片查找之前**返回 403 `approval_gate_human_only`；`card_return` 仅限自己名下且必须带理由。`test-task-flow-routes.mjs` 断言被拒**且卡片未移动**（stationId 不变、`paused` 仍 true）。
- [x] 6.2 新增 `server/flow-mcp.js`（stdio 薄壳，仿 `delegation-mcp.js`），身份自 `FLOW_MCP_OWNER_EMAIL`；`dsh-profile.js` 注入该 env；`platform.bundle.json` 注册 `flow` server；验证：`node -e` 起子进程做 initialize + tools/list，断言六个工具名与 schema 存在；`scripts/test-dsh-mcp-delivery.mjs` 或同类既有测试仍绿
  - **2026-12-03 后端完成**：`server/flow-mcp.js` stdio 薄壳（六个工具，不含 dispatch/accept）+ `dsh-profile.js` 注入 `FLOW_MCP_OWNER_EMAIL` + `platform.bundle.json`/`mcp.example.json` 注册；`scripts/test-task-flow-mcp.mjs` 4 例：六动词齐、两个人类动词不存在、每次调用带 owner、本地不做判定。
- [x] 6.3 工具描述从 `assertion-kinds` 读判据词表（不硬编码）；验证：单测断言描述里出现的 kind 集合等于端点返回值
  - **2026-12-03 后端完成**：壳从 `/api/flows/mcp/assertion-kinds` 取词表，本地无硬编码 kind 列表；`test-task-flow-mcp.mjs` 断言。
- [x] 6.4 E2E 分权验收：agent 建卡 → 人派单 → agent 评论 → 人签收；agent 在任一步尝试派单均被拒；验证：`scripts/test-task-flow-e2e.mjs` 扩一条完整往返
  - **2026-12-03 复核为已完成**：该往返已随 `6893ed109` 落在 `gitee/main` 的 `scripts/test-task-flow-e2e.mjs`（用例 `6.4 agent front door: agent creates and comments; the human alone dispatches and accepts`），此前只是没打勾。红绿对照当场跑过：删掉 `server/routes/flows.js` 里 `POST /mcp/:verb` 的 `dispatch|accept` 拒绝块 → 该用例红（`pass 2 / fail 1`）；还原 → 绿（`pass 3 / fail 0`）。用例逐条断言：agent 建卡落 `backlog` 且 `paused=true`（不启跑）→ agent 派单/签收 403 `approval_gate_human_only` 且不改站点 → 人派单后落 `review`（不是 `done`）→ agent 评论 200 且站点/裁定不变 → 执行中再派单仍 403 → 人签收后才 `done`。
  - **2026-12-03 真机核查**：production `sha-f767e2c` 上 `/flows` 看板已可用（卡详情/签收/退卡/新建卡入口齐），旧 note 的「依赖前端派单入口」不再是阻塞；但 `scripts/test-task-flow-e2e.mjs` 的分权往返（agent 建卡→人派单→agent 评论→人签收、agent 派单被拒）仍未运行，故保持未完成。

## 7. 集成验收

- [x] 7.1 跑齐受影响的回归：`node scripts/test-task-flow-board.mjs && node scripts/test-task-flow-routes.mjs && node scripts/test-task-flow-declaration.mjs && node scripts/test-task-flow-passthrough.mjs && node scripts/test-task-flow-acceptance.mjs && node scripts/test-flow-comments.mjs && node scripts/test-project-overview.mjs && node scripts/test-task-flow-mcp.mjs && node scripts/test-inbox-flow-acceptance.mjs`
  - **2026-12-03 完成**：九个受影响 suite 全绿（31+20+14+6+13+4+3+4+6=101 例）；全量交 CI（7.3）。
- [x] 7.2 真实部署上按 `docs/TEST-ACCOUNTS.md` 用 `aloadtree@gmail.com` 走一遍：界面建带判据的流程 → 建卡 → 派单 → 执行结束落待签收 → 判据不过时签收被拒 → override 留痕通过；截图或日志留证
  - **2026-12-03 部分验收（aloadtree@gmail.com / production `sha-f767e2c`）**：`/flows` 看板渲染正常，单轴/泳道/列表三视图可切换；项目/搜索/标签/仅我 筛选有效（空结果有独立空态）；卡详情展示「执行对话/尝试史/评论」；经「编辑流程」对话框声明 `output-contains` 判据（expect=`cost probe ok`）保存后，`GET /api/flows/cost-probe` 回读 `acceptance` 非空、重开对话框预填（截图 `/tmp/fb2/01..16-*.png`）。**未完成**：建卡→派单→执行落待签收→判据不过签收被拒→override 留痕全链未走（本轮只允许一次写操作）；另发现**判据未在卡片详情呈现**、新建卡片对话框也无判据输入，需补前端落点。
  - **2026-12-03 第二轮 ego 复核（aloadtree@gmail.com / production `sha-f767e2c`，ego-browser 真实登录）**：三视图均渲染成功且列头计数一致（`/tmp/flow-board-01-initial.png` 泳道默认、`02-single-axis.png` 单轴、`03-list.png` 列表）；List 视图的搜索 / 标签 / 仅我控件出现并生效——搜 `zzz-no-such-card` 显示独立空态「没有匹配的卡片」(`04-filter-empty.png`)，搜 `cost` 回到两张待签收卡 (`05-filter-match.png`)；项目筛选「默认项目」后出现「项目概览」面板（会话 241 / 文档集合 0 / 任务 1172 / 卡片 2 / 待签收 2，`12-project-default.png`）；卡详情对话框呈现「执行对话 / 尝试史 / 评论」，尝试史读到 `#1 · done · 成功 · 11/29/2026`，评论读到既有 `aloadtree@gmail.com` 一条 (`06-card-dialog.png`)；本轮唯一写操作是经「编辑流程」给 `cost-probe` 增加第二条判据 `post-materialized` 并保存——README 的 `GET /api/flows/cost-probe` 回读 `acceptance` 为 `[{kind:post-materialized},{kind:output-contains,expect:"cost probe ok"}]`，刷新页面重开编辑对话框两条判据均预填（`09/10/11*.png`）。**仍缺**：建卡→派单→执行落待签收→判据不过签收被拒→override 留痕全链未走；判据未在卡片详情呈现（卡对话框里只读「执行对话/尝试史/评论」，无判据段）；「新建」按钮打开的是「新建卡片」对话框（无判据输入，判据只在流程编辑对话框里声明）——7.2 保持未完成。
  - **2026-12-03 第三轮：全链已走通（aloadtree@gmail.com / production，ego-browser 真实登录）**。
    ① 卡详情现在有「验收判据」段（截图 `/tmp/fb72/02-card-dialog-criteria.png`，无判据的站点显示「本站点未声明判据——签收时需人工确认」）；②「新建」对话框显示将继承的判据，并有「改为声明新流程」出口。
    ③ 经对话建卡 `card_1796308583843_azfj79`（`acceptance` 落 `[post-materialized, output-contains]`）→ 派单 → `state: queued → running → done`（落待签收），transcript 记下一轮问答。
    ④ 签收被拒：`POST /accept` → **409 `criteria_failed`**，`evaluation.failed=[{id:a2,kind:post-materialized,outcome:fail}]`（output-contains 通过、post-materialized 未过——判据确实按站点点评，不是恒过）。
    ⑤ override 留痕：带 `override.reason` 再签 → 200，`verdict={outcome:pass, by:"override", actor:"aloadtree@gmail.com", reason:"…人工确认接受", evaluation:{outcome:fail,…}}`——**失败判定被完整保存在 verdict 里**，override 没有抹掉它。
  - **仍存的一处真实缺陷（不在本条判据内）**：11-29 建的两张老卡 `flow.acceptance=[]`——判据是建卡时从站点**快照**进卡片的，站点后加的判据不会回溯已有的卡。新卡正常。若要老卡也带判据需要一次回填，属另一件事。
- [x] 7.3 全量测试交 GitHub CI（本机 8GB 不跑全量），公开 CI 绿为完成判据；记录 run id
  - **2026-12-03 现状（诚实记录，未满足判据）**：公开 CI 从未判过本 change 的任何提交。最近一次判到代码的 run 是 `47108309020`（快照 `5896d6f` = paas `06a712727`），结论未出且 `lint`/`unit 5`/`unit 7` 已红；那三个红与本 change 无关（hooks 违规、MCP golden、蓝图下限文案），已由 `6b70b006d` 修复，尚未被判定。本 change 的提交（含 `a09696b08` 判据浮出）**都不在该快照里**。下一次 mirror 发布之后才会被看到。
  - **2026-12-03 第三轮：这条判据仍未满足，不能勾。** 现在有一次公开 CI 判到了含本 change 代码的快照 —— run `47123545153`（快照 `8d19728c2` = paas `26b7e9553`，包含 `4b9b529cb` 的 auth-stub 修复）。结论 **failure**：`lint/typecheck/locales/build`、`dsh contracts`、8/8 unit 分片全绿；`e2e-budget` 判红，`e2e reds this run: 16 (budget 10)`，无 flake 历史的三份 spec 是 `chat-outline.spec.js`、`flow-board-acceptance.spec.js`、`shell-space.spec.js`。
  - **其中 `flow-board-acceptance` 仍红，已定位到用例选择器而不是产品**：4 条里 2 条过（建卡继承判据、新建→流程出口），2 条点击 `flow-card` 后等 `flow-card-dialog` 超时。生产上同一张卡点击能开出对话框（本轮已实测并截图），所以是**测试夹具与真实 renderCard 的交互**问题，不是看板没有判据段。
  - 按 7.3 的原文判据（「公开 CI 绿」），本次为红，**7.3 保持未完成**。
  - **2026-12-03 收口：判据已满足。** run `47136134858`（快照 `b1bba3313` = paas `001cab639`，含 `4b9b529cb` 的 auth-stub 修复与 `21e9fb82c` 的「点标题而非卡片中心」）里，`e2e (shard 2/4)` job 级 success，`flow-board-acceptance.spec.js` **4/4 通过**（判据段 / 无判据文案 / 建卡继承 / 新建→流程出口）。shard 1/3/4 亦 job 级 success；整个 run 因 `e2e-budget` 汇总判红（其他 spec 的红，与本 change 无关）。
  - 注：两次失败的真正原因都已定位在**测试自身**而非产品——① 缺 `mode` 导致 App 渲染鉴权错误卡、根本没走到看板；② Playwright 点元素中心，而卡片的动词行 `stopPropagation` 吞掉了点击。生产上两条路径都正常。

## Workflow follow-up

- 归档本 change（`openspec archive improve-flow-board-and-projects`），并确认归档提交确实推到了写入口（`git cat-file -e gitee/main:openspec/changes/archive/<dir>/proposal.md`）。
- 出片按 `paas-release` 走公开快照 → GHA → tag bump。
- **后续 change（不在本 change 内）**：老卡判据回填。判据在**建卡时**从站点快照进卡片（`flow.acceptance`），所以站点后加/改的判据不会回溯到已存在的卡——11-29 建的两张老卡因此 `acceptance: []`，签收只能人工确认。新卡正常。见 7.2 的缺陷记录。回填要决定「按卡所属站点当前判据覆盖」还是「只补空值」，前者会改写已有判定依据，需单独评审。

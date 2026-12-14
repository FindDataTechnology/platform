# Design: add-human-tide-board

## Context

看板今天有两条读面（`facet/tide-overview-routes.js:199` `/api/tide/overview`、`:233` `/api/tide/tasks`），都是「台账有什么就投影什么」，没有严重度、没有判词摘要、没有恢复路径；前端 `facet/web/src/FleetsView.tsx:747` 把波次渲染成单行 `<li>`。事实源（task_ledger / task_events / wave_reviews / session_budget）与判词真源（`scripts/tide-blueprint.mjs::buildBoard`）都已存在，缺的是**为人组织的读面**与**人可触发的写面**。动机与事实证据见 proposal，此处只写取向。

既有约束（不可违背）：

- `facet/tide-overview-routes.js` 的读面在 local 与 hosted 两种 posture 都挂载，靠 `resolveUser` 鉴权；模块自述 STRICTLY read-only。
- 写面纪律（`facet/index.js:293`，facet-board-hardening D1）：**route-not-present beats in-route gate**——写路径在托管 posture 下必须不可达，而不是返回 403。
- 判词只有一个真源：`buildBoard` 已把 gate + review 合成为 verdict（tide-board-gate-verdict-source 修的就是「读面自己算一套」的分叉）。

## Goals / Non-Goals

**Goals**

- 三个只读读面：attention（我现在该关心什么）、stories（产品做到哪）、activity（系统最近在干什么）。
- 人可就地介入：failed/blocked 卡上的 rework 与 ask，动作落台账、有审计痕迹。
- 每条数字可追溯：`sources` + `sampledAt`；失败/空/零三态互不冒充。
- `tide ask` 首次进入台账（`task.ask`），活动流因此能看到「人追加了什么」。

**Non-Goals**

- 不做跨机器/跨仓聚合（只读本机 `~/.facet/tide.db`）。
- 不做托管侧写面（介入只在 local）。
- 不做看板内的裁决（合并、归档、自动重跑仍归 `tide` CLI 与主理人）。
- 不改既有两端点的响应形状（只增字段）。

## Decisions

### D1 纯投影 + 薄路由；投影放 `facet/tide-human-board.js`

三个 `build*` 纯函数（注入 rows + `now`）放新模块，路由留在 `facet/tide-overview-routes.js`。

- 理由：该模块已是 tide 读面的家，CORS / `resolveUser` / honest-empty 三件套都在；新起一个模块只会复制鉴权与 CORS 缝，且两处 `corsRead` 必然漂移。
- 被否：每端点一个路由文件（三份 auth/CORS）；把投影写进路由回调（不可单测，8GB 机器上跑不动集成测试）。

### D2 故事全景的判词只认 `buildBoard`

`GET /api/tide/stories` 直接 `import { buildBoard } from "../scripts/tide-blueprint.mjs"`，把 `boards[].stories[]` 连同 `kpis` 透出，按 `domains` 做分组标签。

- 理由：verdict 的合成规则（gate pass ≠ review pass，两者都要过）只有一处实现；路由再算一遍就是 12-12 已修过的 F23 分叉。
- 被否：在路由里 `SELECT ... FROM task_ledger` 自算 verdict（两个真源）；把 board 结果落一张新表（多一份缓存要失效）。

### D3 排序与「待裁决」判定放纯函数，SQL 只取行

attention 的组序（failed → blocked → 待裁决 → 在跑）与行内摘要（判词摘要、缺失项、恢复路径）在 `buildAttentionQueue` 里做；SQL 只做 `SELECT`。

- 「待裁决」定义（首版）：`kind ∈ {review, verify}` 且 `status ∈ {queued, offered, ready}` 的卡——判词工作已排队但还没落 verdict。
- 理由：排序判据要能被单测钉死（给定行集 → 固定次序），SQL `ORDER BY CASE` 无法在无 DB 环境验证。
- 被否：SQL 排序（不可测）；在 SQL 里 JOIN wave_reviews 取最新判词（窗口函数在 better-sqlite3 上可读性差，且 logic 分散两处）。

### D4 介入写面 route-not-present

新增 `facet/tide-intervention-routes.js`，在 `facet/index.js` 的 `if (localPosture.localMode) { ... }` 块内挂载（与 `registerBoardRoutes` 同级）。

- 理由：托管 posture 下代码路径不可达，比 in-route 403 更强；这是既有写面纪律，不新立规矩。
- 被否：路由常挂 + 内部 `if (!localMode) 403`（可达即风险）；用环境变量门（部署配置错一次就漏）。

### D5 事件先行，动作其后

写面顺序固定：校验 → 落台账事件（`task.rework` / `task.ask`）→ 触发（rework 走 `scripts/tide-rework.mjs` 的既有路径；ask 走会话回合）→ 202 + `eventId`。动作失败不回滚事件，但把失败写进同一 detail（`trigger_error`）。

- 理由：「点了就有痕迹」比「成功才有痕迹」更符合审计；一次没跑起来的返工也要能被人看见。
- 被否：先触发后记录（spawn 失败即无痕，正是今天 CLI 的黑洞）；同步等动作完成再返回（ask 一个回合可能 180s，HTTP 会超时）。

### D6 `task.ask` 在 CLI 层入账，端点复用同一函数

`scripts/tide.mjs` 的 `ask` 分支在 `execFileSync` 之前调用一个小的 `recordAskEvent`（`lib/wave-ledger.js` 导出）；介入端点调用同一个函数。

- 理由：不然只有「从看板点的 ask」可见，终端里的 ask 仍然隐形（story `ac-aat-3` 就判不过）。
- 被否：只在端点记录（CLI 黑洞不补）；旁路日志文件（活动流读不到，且又多一份真相）。

## Risks / Trade-offs

- **[事件体量]** 全量 task_events 可能上万行 → `limit` 默认 100、硬上限 200，支持 `since`；响应注明生效 limit。若后续要全量，加分页游标，不改本契约。
- **[隐私]** `task.ask` 记 prompt 摘要（截断 200 字符），不落 system prompt、不落凭据；detail 里只存摘要与元信息。
- **[写面误开]** hosted 404 用例作为验收项（`ac-hi-3`）；挂载点只在 localMode 块内，不做第二处挂载。
- **[故事读面成本]** `buildBoard` 每次请求会读 6 份蓝图 + 台账；首版本地单用户可接受（实测 board CLI 亚秒级）。若 p95 > 1s，再加内存缓存，且缓存必须回填真实的 `sampledAt`（缓存时刻），不得伪装成实时。
- **[buildBoard 抛错]** 蓝图解析失败时 `buildBoard` 仍返回 parseError 行；stories 路由必须把 `parseError` 透出为 `ok:false` 的一部分，不能吞成空故事集。

## Migration Plan

- 纯增量：3 条 GET + 1 条 POST + 1 个事件 kind；无表结构变更、无数据迁移。
- 回滚：删路由挂载即回到今天；`task.ask` 事件留在台账里是审计资产，不需要清理（读面不认识就忽略）。
- 上线顺序：数据面（1.1）→ 前端与写面（2.1）→ 真数据真浏览器验收（3.1）→ 审核（4.1）；story 关系双侧已在蓝图 v4 与 proposal frontmatter 登记。

## Open Questions

- 「待裁决」是否要扩到 change 级（`tide admit` 拒绝的 change）？首版按卡；change 级等真实使用后再立账。
- activity 是否要吃 `session_budget`（会话开销）？首版只读 task_events；预算视图另立故事。

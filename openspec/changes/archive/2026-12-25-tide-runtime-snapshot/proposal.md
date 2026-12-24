---
stories: [us-tide-runtime-snapshot]
lane: deep
---

# Proposal: tide-runtime-snapshot — 运行态只读聚合快照 + working 口径纠偏

## Stories

- us-tide-runtime-snapshot

## Why（2026-12-25 用户实测纠偏）

1. **统计口径错误**：`facet/tide-slots.js` 的 `readSlotsSnapshot()` 把
   `claim.inferred` / 领到 claim 且 worker 进程还活着都标成 `working`。槽位领到条目后还要同步工作树、
   过卡级闸，此时没有 `facet chat` 回合、没有 `session_budget` 未关闭会话、台账也没有
   `task_ledger.status='running'`，看板却显示 15–18 个 working。用户原话：
   「我没有看到由 tide 发起的正在运行的任何一个 working，你的数据的统计方式是错误的，这是必须首先解决的问题」。
2. **运行监控查询分散且阻塞**：看板/巡检/助手各自同步跑 `ps`、`psql`、tail 日志，
   `/api/tide/slots` 单次约 2–5s（历史曾 5.1s），每 5 秒轮询堆积会阻塞 facet 主事件循环，
   甚至让 broker 被系统杀掉重启。用户要求：「通过一个接口，拿到全面的运行状态，而不用每次都要分批请求」。
3. **派发诊断不可见**：台账里 `task.transition ... reason=interrupted`、ACP 失败、429 降档、
   `pack 未找到` 等信息散落在多个日志和事件表，每次排查都要翻多轮。

## What

- `facet/tide-slots.js`：重定义槽位状态：
  - `working`：只认真实活跃 agent 回合（进程树出现 `facet chat` / `taskPid`）或该 `taskId` 在
    `session_budget.closed_at IS NULL` 有未关闭会话、或在 `task_ledger.status='running'` 中。
  - `preparing`：已领 claim、worker/`tide-run-backlog` 活着但尚未起回合（不再算 working）。
  - `stale` / `dead` / `idle` 语义保留；`occupied = working + preparing + stale`，dead 不算占用。
  - 蓝图 `activeSlots` 只统计 `working`；`runningTasks` 返回台账 running 卡列表。
- `facet/tide-runtime.js` + `facet/tide-runtime-worker.mjs`：只读聚合快照
  `GET /api/tide/runtime`（`schema=tide-runtime/v1`）
  - sections：`slots`（含 slots/blueprints/planPreview）、`dispatch`（pull-plan 模式分布/顺序/新鲜度）、
    `pump`（heartbeat/locks/进程数）、`tasks`（台账状态计数、running、近 15 分钟事件与失败）、
    `changes`（phase 计数）、`services`（launchctl 5 个服务）、`resources`（load/mem/disk/process）、
    `ci`（ci-reader-state）、`errors`（四份日志最近错误、pack 未找到计数）。
  - 采集在 `worker_threads` 中执行，facet 主事件循环只读内存缓存；默认 TTL 10s、stale 45s，
    带 `observedAt`/`ageMs`/`stale`/`degraded`/`refreshing`。
  - `?view=summary` 返回约 3KB 的紧凑摘要（实测 3,062 bytes）供巡检/值守使用；默认全量约 82KB。
  - 只读：不触发重启、清锁、派单、合并等写操作。
- `GET /api/tide/slots` 兼容旧调用方，但数据来自同一个 runtime 缓存，不再在 HTTP 请求里同步跑
  `ps`/`psql`。
- `facet/web/public/observability.html`：改读 `GET /api/tide/runtime`，工位墙分列
  真实在跑 / 启动中 / 异常；`preparing` 不再显示为在跑。
- `lib/steward-duty-workflow.js`：tide-watch 值守采集调用
  `GET /api/tide/runtime?view=summary`，把 `runtime` 摘要带进值守 prompt；失败如实记 `ok:false`。
- `facet/assistant-routes.js`：观测助手工位快照文案同步新口径。

## Out of scope

- 本次不修复 ACP 失败/429 降档或卡级调度逻辑本身；runtime 快照把 `pack 未找到`、
  `interrupted`、429 降档等暴露为 `summary.issues` / `tasks.recentFailures` / `errors`，供后续派发修复使用。
- 不改生产集群发布通道。

## 验证

- 单测：`node --test facet/tide-slots.test.mjs facet/tide-runtime.test.mjs facet/tide-runtime-route.test.mjs facet/assistant.test.mjs facet/tide-overview-routes.test.mjs test/steward-duty-workflow.test.mjs`
- 蓝图 strict：`node scripts/check-product-blueprint.mjs`
- 本机实测：3155 `GET /api/tide/slots` / `GET /api/tide/runtime?view=summary` / `observability.html`。
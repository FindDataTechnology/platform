---
stories: [us-collab-auto-projection, us-collab-context-pack]
lane: deep
---

# Proposal: facet-collab-auto-context — 长期协作 P1：常驻自动投影与智能体上下文包

## Stories

- us-collab-auto-projection
- us-collab-context-pack

## Why

`product-blueprints/long-term-collaboration.yaml` 把「常驻自动投影、实时工作驾驶舱与失败重试」和「智能体可读上下文包与跨 harness 接力」列为长期协作层首批基础故事（O1、O2）。Work Narrative v1 已经能手工/CLI 投影四类权威对象并复用智语话题，但看板仍靠人点同步、投影失败没有持久状态与退避、没有 `sourceVersion/fingerprint`，智能体开工也拿不到与看板同源、可预算裁剪、可回溯引用的上下文；跨会话/跨 harness 接力仍需重复交代背景。Goal Loop 的 `long-term-collaboration-v1` 目标已声明 7 个候选，但当前无可用 token 无法开泵自动派发；按用户授权由 MainAgent 走 Tide 特殊流程直接实现、验证、同步运行树并记账。

## What Changes

1. **投影运行账本与自动调度**：
   - `lib/work-narrative-store.js`：新增 `work_narrative_projection_runs` / `work_narrative_projection_state` 两表与 `recordProjectionRunStart/finishProjectionRun/getProjectionState/listProjectionRuns/getProjectionStatus/measureProjectionLag`；`appendEvent` 支持注入 `now`。
   - `lib/work-narrative-projection-runner.js`：`runProjectionTick` 每次 tick 记录 `startedAt/finishedAt/durationMs/lagMs/status/errors`，失败持久化 `lastError/retryCount/consecutiveFailures/nextRetryAt` 并指数退避，下一次成功清除失败状态；`partial` 表示部分源失败但其他投影器仍产出。
   - `facet/narrative-projection-schedule.js` + `facet/index.js`：broker 常驻调度（启动 3s 首 tick，默认每 30s 可配，`retry_wait` 周期跳过，手动 trigger 强制）；shutdown 停止定时器。
   - `lib/work-narrative-projectors.js` / `lib/work-narrative-topic.js`：叙事与事件写 `sourceVersion/fingerprint`，智语话题消息 meta 与正文携带同一版本与指纹，重复 tick 事件/话题消息幂等。
2. **投影状态与看板自动刷新**：
   - `facet/narrative-routes.js`：`POST /api/work-narratives/sync` 走 runner 并返回 `projection`（真实失败 500 `WORK_NARRATIVE_PROJECTION_FAILED`）；新增 `GET /api/work-narratives/projection`（状态、freshness、stale、config、最近 runs；PG 不可用 503 不伪造 0）。
   - `facet/web/public/work-narratives.html`：页头投影状态条、`?refreshMs=`/`window.FACET_NARRATIVE_REFRESH_MS` 可配轮询（默认 10s，隐藏暂停），自动刷新列表/投影状态/当前详情。
3. **确定性上下文包与注入**：
   - `lib/work-narrative-context.js`：`work-narrative-context/1` 字节稳定 JSON/Markdown；字段覆盖目标/阶段/下一步/阻塞/决策/未决问题/生效标准版本/证据事件引用/记忆与知识引用；无引用断言丢弃、草稿标准排除；预算 300..12000（默认 2400），按文档化优先级裁剪且不越预算。
   - `lib/goal-loop-work-adapter.js`：Goal work card 注入 `narrativeContext` 引用 + pack，prompt 增加上下文包引用段。
   - `facet/cli/work-session.mjs` + `packages/facet-kernel/src/work.js`：`openWorkHarnessSession` 解析 `narrativeContext`/`narrativeId`，将上下文包段落注入 harness system prompt/promptPrefix，返回 `narrativeContext` 并写入执行器 `facts/evidence`；缺失叙事显式 `NARRATIVE_NOT_FOUND`。
4. **CLI / HTTP / MCP**：
   - `facet/cli/narrative-commands.mjs`：新增 `facet narrative context` 与 `facet narrative projection`，`sync` 输出附 `projection`。
   - `facet/narrative-routes.js`：新增 `GET /api/work-narratives/:id/context?format=json|md`。
   - `server/work-narrative-mcp.js`：stdio MCP 工具 `work_narrative_context`、`work_narrative_list`，缺叙事返回显式 `WORK_NARRATIVE_NOT_FOUND`。
5. **蓝图/文档/测试/收口**：蓝图两条故事挂 `links.changes`；`docs/work-narrative.md` 记录投影/裁剪口径；新增 `test/work-narrative-context.test.mjs`、`test/work-narrative-context-pg.test.mjs`、`test/work-narrative-board-polling.test.mjs` 并扩展 `facet/work-narrative-routes.test.mjs`；同步 `paas-tide-local-wt` 运行树并重启 broker 做真实入口冒烟；写 `tide.changes` 台账并推送。

## Out of scope

- 不开启 Tide 泵/不调用 dispatcher（当前无 token），不自动开 Goal Loop round；
- 不做长期标准目录（O3）、attention queue（O4）、企业交互 profile（O5）、记忆/知识回写（O6）、分世代指标（O7）；本轮只落地 O1/O2 两条基础故事；
- 不引入 SQLite 回退或第二套话题/消息账本；不调用 LLM 生成上下文内容（全部确定性投影 + 引用）；
- 不为 MCP 额外注册外部平台目录/工作台（本轮提供 stdio 入口与测试，供后续 agent 装配接入）。

## 判据

- `TIDE_ALLOW_PG_IN_TESTS=1 node --test test/work-narrative-core.test.mjs facet/work-narrative-routes.test.mjs test/facet-goal-loop-drive-pg.test.mjs test/work-narrative-pg.test.mjs test/work-narrative-context.test.mjs test/work-narrative-context-pg.test.mjs test/work-narrative-board-polling.test.mjs facet/cli/work-session.test.mjs test/facet-goal-loop-pg.test.mjs` 全绿；
- `node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 通过，`openspec validate facet-collab-auto-context --strict` 通过；
- 运行树 `paas-tide-local-wt` 同步并重启 `cloud.finddata.facet-broker` 后：`GET /api/work-narratives/projection` 有真实状态与 runs、`GET /api/work-narratives/goal:long-term-collaboration-v1/context` 返回真实 pack、`/work-narratives` 展示投影状态条并可自动刷新；真实运行面证据写入 tasks.md；
- 归档 change 并写入 `tide.changes` 归档行，提交推送 `gitee main`。

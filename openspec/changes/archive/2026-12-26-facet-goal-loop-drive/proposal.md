---
stories: [us-goal-gap-scanner, us-goal-work-adapter, us-goal-drive-surface]
lane: deep
---

# Proposal: facet-goal-loop-drive — Goal Loop 执行侧闭环（扫描 / 派发 / 独立验证 / 可见面）

## Stories

- us-goal-gap-scanner
- us-goal-work-adapter
- us-goal-drive-surface

## Why

v1（`facet-goal-loop`）已经把目标契约、证据候选排序、本地收敛→CI 双层轮次、PG 持久化、停机决策包与只读 API 固化成 Facet 级控制面，但明确留下三块空白：候选靠人手写、执行靠人手动派任务/上报事件、执行状态没有可见面。用户要求「把所有需要做的全部做了」，本 change 补齐执行侧闭环：

- 自动从仓库真实状态（未覆盖蓝图故事 + 活跃 change 未完成任务）扫描带证据候选；
- 用 Facet 通用 work 内核派发聚焦候选的 run-card，回填独立本地/CI 验证事件，本地多 loop 与 CI 红自动派生下一轮任务；
- 提供 `facet goal scan/drive` CLI、round execution 元数据 API 与 observability 只读面板。

## What Changes

1. **契约与 round execution 扩展**
   - `goal-loop/1` 新增 `verification`（`localCommand`/`ciCommand`/`timeoutMs`）与 `execution`（`space`/`project`/`node`/`repo`/`role`/`workerCapabilities`/`allowedHarnesses`/`maxTokens`/`deadlineSeconds`），缺省安全值、非法值 fail-closed。
   - `goal_rounds` 增加 `execution JSONB DEFAULT '{}'` 并在 store/控制器读写；`patchRoundExecution` 支持按 roundId 或 open round 合并 execution；list 摘要带 `openRound.execution`。
2. **自动 gap 扫描器 `lib/goal-loop-scanner.js`（goal-loop-gaps/1）**
   - 扫描 `openspec/changes/*`（排除 archive）的 `tasks.md` 勾选状态，生成 `change:<id>` 候选并附未勾选数量/任务行证据。
   - 扫描 `product-blueprints/*.yaml` 的 `user_stories`，对未 verified 且无活跃载体、无已知已归档载体或存在孤立 `links.changes` 的故事生成 `story:<blueprint>:<storyId>` 候选。
   - 支持 `blueprint`/`domain`/`changes` 过滤、`limit`（0=不限，上限 200）、`excludeIds` 去重；确定性评分排序；`facet goal scan` 支持 `--dry-run`，带 `--goal` 时自动追加候选（已存在 id 跳过）。
3. **Facet work 执行适配器 `lib/goal-loop-work-adapter.js`（goal-loop-work/1 + goal-loop-drive/1）**
   - `resolveGoalWorkConfig`：CLI flags > contract execution/verification > env/repo 默认；校验 timeout。
   - `buildGoalRoundWorkCard`：确定性 taskId `goal-<goalId>-r<round>-a<localAttempts>-c<ciRetries>`、一次性 cadence、deadline、requires.kinds=["harness"]、allowed_harnesses、候选聚焦 prompt（目标/完成定义/非目标/候选证据/scope/进度/历史事件/CI 红提示/不得删改测试）；packs 可用时装配 `capability-set/1` 快照（role/budget/候选文本匹配），不可用时合法卡并在 `input.goalLoop.capabilitySetNote` 标注。
   - `driveGoal`：tick 开轮 → 声明/读取 work 任务 → 回填事件；`committed` 必须再跑独立 `localCommand` 才 `local_green`，失败 `local_attempt_failed` 并自动派发下一本地尝试任务；`ci_pending` 跑 `ciCommand` 得 `ci_green`/`ci_red`，CI 红自动派生新 `ciRetries` 任务；未配置命令停在 `awaiting_verification`/`awaiting_ci` 不消费事件；`not_executed/no_executor` → `blocked_no_executor` 不消耗尝试；`predicate_failed`/`abandoned`/其它 not_executed 记 `local_attempt_failed`；验证结果先持久化到 `round.execution` 再发事件以支持崩溃重放；`maxSteps` 防死循环。
4. **用户面：CLI / API / 只读看板**
   - `facet goal scan` 与 `facet goal drive`（`--scan`/`--no-dispatch`/`--no-ci`/`--local-command`/`--ci-command`/`--work-url`/`--work-backend`/`--packs-dir`/`--max-steps` 等），单行 JSON 输出与结构化错误（USAGE 退出码 2）。
   - `GET /api/goal/loops` 与 `/:goalId` 暴露 round execution 元数据（列表 `openRound.execution`、详情 `rounds[].execution`）。
   - `facet/web/public/observability.html` 新增 Goal Loop 只读面板（目标/活跃/暂停/已完成 pill、卡片、表格展示 round/workTaskId/workState/localVerify/ciVerify/pauseReason/decision），接入 `refreshAll` 与 60s 定时器，失败在 `#goalerr` 显式报错不造零。
5. **蓝图与测试**
   - `product-blueprints/goal-driven-self-iteration.yaml` 升 v2：新增 3 条 story 挂本 change，更新 outcomes / out_of_scope / history。
   - 新增 `lib/goal-loop-scanner.test.mjs`、`test/facet-goal-loop-drive-pg.test.mjs`（真实 PG 临时库 + memory work store + fake session executor + spawn CLI）；更新 `lib/goal-loop.test.mjs`、`facet/goal-routes.test.mjs`、`facet/observability-html.test.mjs`、`test/facet-goal-loop-pg.test.mjs`。

## Out of scope

- 不扫描远程 issue/PR/外部日志，只扫本仓蓝图与活跃 OpenSpec change；
- 驱动层不直接起 LLM 进程，实际执行交给 Facet work broker/harness；Tide 是首个消费方；
- 不做 token/费用计账预算（execution.maxTokens 只用于能力集装配预算）；
- 不自动 push/deploy/合并，不修改生产数据；
- 不新增可编辑看板写操作，看板只读；
- 不引入 SQLite 回退。

## 判据

- `node --test lib/goal-loop.test.mjs lib/goal-loop-scanner.test.mjs facet/goal-routes.test.mjs test/facet-goal-loop-pg.test.mjs test/facet-goal-loop-drive-pg.test.mjs facet/observability-html.test.mjs` 全绿（含真实 PG 临时库端到端与 spawn `facet goal scan/drive` CLI）；
- `openspec validate facet-goal-loop-drive --strict` 通过；
- `node scripts/check-product-blueprint.mjs product-blueprints/goal-driven-self-iteration.yaml --strict` 通过；
- 归档后 `openspec validate goal-loop --type spec --strict` 通过，PG `tide.changes` 写入归档行，提交推 gitee main，同步 local-wt/pump-wt 重启 broker 后真实 CLI/API/看板面板复核通过。
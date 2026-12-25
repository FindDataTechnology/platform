# Tasks —— facet-goal-loop-drive

本 change 由 MainAgent 走 Tide 特殊流程在无 token、未启用 dispatcher 的条件下直接实现、验证并收口（不伪造 task_ledger 的派发/完成记录）。

## 1. 实现

- [x] 1.1 契约 verification/execution 扩展与 round execution 持久化
  - `lib/goal-loop.js`：新增 `DEFAULT_GOAL_VERIFICATION` / `DEFAULT_GOAL_EXECUTION`、`normalizeGoalVerification` / `normalizeGoalExecution`；`GOAL_CONTRACT_KEYS` 接受 `verification`/`execution`，未知字段、非法 timeout/maxTokens/deadlineSeconds fail-closed；`createRound` 带 `execution:{}`。
  - `lib/goal-loop-store.js`：`goal_rounds` 增加 `execution JSONB NOT NULL DEFAULT '{}'` 与 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`；decode/insert/saveRound 读写 execution。
  - `lib/goal-loop-controller.js`：新增 `patchRoundExecution` 合并写入；`listGoalSummaries.openRound` 带 `execution`。
  - 测试：`lib/goal-loop.test.mjs`、`test/facet-goal-loop-pg.test.mjs` 覆盖默认值/非法值/patchRoundExecution/跨连接读回；`node --test ...` 33 pass（含后续段）。

- [x] 1.2 自动 gap 扫描器 `lib/goal-loop-scanner.js` + `lib/goal-loop-scanner.test.mjs`
  - 扫描活跃 `openspec/changes/<id>/tasks.md`（排除 archive）：`change:<id>` 候选带未勾选数量与未完成任务行证据；仅剩余收尾的活跃 change 也给低分候选。
  - 扫描 `product-blueprints/*.yaml` 未 verified 故事：跳过被活跃 change 承载或被已归档 change 承载；无载体或孤立 `links.changes` 生成 `story:<bp>:<storyId>` 候选（证据含 status/linked changes/acceptance）。
  - 支持 `blueprint`/`domain`/`includeChanges`/`scanBlueprints`/`scanChanges`/`excludeIds`/`limit`；schema `goal-loop-gaps/1`；确定性评分排序；不存在的仓库/越界 limit 结构化错误。
  - 验收：`node --test lib/goal-loop-scanner.test.mjs` 2/2 pass；真实仓扫描 `blueprint=goal-driven-self-iteration` 返回 30 个活跃 change 候选、0 个重复故事候选。

- [x] 1.3 Facet work 执行适配器 `lib/goal-loop-work-adapter.js` + `test/facet-goal-loop-drive-pg.test.mjs`
  - `resolveGoalWorkConfig`：flags > contract verification/execution > env/repo 默认；显式 null 可清空命令；timeout 1..3600000 校验。
  - `buildGoalRoundWorkCard`：确定性 taskId `goal-<goalId>-r<round>-a<localAttempts>-c<ciRetries>`；cadence `{kind:"at", at: now+1000ms}`；deadline.seconds_max；requires.kinds=["harness"] + workerCapabilities/project/node；allowed_harnesses、space；prompt 含目标/完成定义/非目标/候选证据/scope/轮次进度/最近事件/CI 红提示/不得删改测试。packs 可用时 `catalogFromPacksDir` + `resolveCapabilitySet` 产出 capability-set/1 快照；packs 缺失仍合法并标 `capabilitySetNote`。
  - `driveGoal`：可选 scan 加候选 → tick 开轮 → 声明/读取 work task → 根据状态回填：committed 跑独立 localCommand（先持久化 execution.localVerify 再发事件，支持重放）；local_green 进 ci_pending 跑 ciCommand（持久化 ciVerify）；local 失败/ci_red 在预算内自动派生新 a/c 任务；无命令停 awaiting_verification/awaiting_ci；not_executed/no_executor 只报 blocked_no_executor 不消耗尝试；predicate_failed/abandoned/其它 not_executed 记 local_attempt_failed；maxSteps 防死循环。
  - 验收：`TIDE_ALLOW_PG_IN_TESTS=1 node --test test/facet-goal-loop-drive-pg.test.mjs` 5/5 pass（真实 PG 临时库 + memory work store + fake session executor 全链路 local 失败→a2→local 绿→CI 红→a2-c1→CI 绿→completed；awaiting_verification / no_executor / abandoned+预算暂停 / guard_false / scan+no-dispatch / spawned CLI）。

- [x] 1.4 用户面：`facet goal scan/drive` CLI、execution API 与 observability 面板
  - `facet/cli/goal-commands.mjs`：新增 `scan`（`--goal/--repo/--blueprint/--domain/--change/--limit/--dry-run/--no-blueprints/--no-changes`）与 `drive`（`--goal/--repo/--scan/--blueprint/--domain/--change/--scan-limit/--space/--project/--node/--role/--packs-dir/--local-command/--ci-command/--timeout-ms/--work-url/--work-dir/--work-root/--work-backend/--no-dispatch/--no-ci/--max-steps`）；单行 JSON 包装 `{ok:true,...}`；USAGE 退出码 2；`--work-backend memory` 可用于无副作用烟测。
  - `facet/goal-routes.js`：列表与详情通过现有 GET 路由暴露 execution（新增路由测试断言）。
  - `facet/web/public/observability.html`：新增 Goal Loop 只读面板（`#goal-total/#goal-active/#goal-paused/#goal-done/#goalCards/#goalTable/#goalerr`），fetch `api/goal/loops`，表格展示 round/workTaskId/workState/localVerify/ciVerify/pauseReason/decision；接入 `refreshAll` 与 60s 定时器；读取失败写 `#goalerr`。
  - 验收：`node --test facet/goal-routes.test.mjs facet/observability-html.test.mjs` 10/10 pass；spawned CLI 测试覆盖 scan 追加/去重/dry-run/drive --no-dispatch/usage exit2。

- [x] 1.5 蓝图与 OpenSpec change
  - `product-blueprints/goal-driven-self-iteration.yaml` 升 version 2：新增 `us-goal-gap-scanner`、`us-goal-work-adapter`、`us-goal-drive-surface` 三条 ready story 均 `links.changes: [facet-goal-loop-drive]`；补 O7-O9 outcomes、更新 out_of_scope 与 history。
  - `openspec/changes/facet-goal-loop-drive/`：proposal（stories/lane deep/Why/What Changes/Out of scope/判据）、`.openspec.yaml`、delta `specs/goal-loop/spec.md`（4 requirements / 9 scenarios）、`tasks.md`、`tasks.yaml`。

## 2. 审核

- [x] 2.1 规则/规格一致性与全套测试
  - `node scripts/check-product-blueprint.mjs product-blueprints/goal-driven-self-iteration.yaml --strict` → OK — 6 story(ies), version 2。
  - `openspec validate facet-goal-loop-drive --strict` → valid（4 requirements / 9 scenarios）。
  - `TIDE_ALLOW_PG_IN_TESTS=1 node --test lib/goal-loop.test.mjs lib/goal-loop-scanner.test.mjs facet/goal-routes.test.mjs test/facet-goal-loop-pg.test.mjs test/facet-goal-loop-drive-pg.test.mjs facet/observability-html.test.mjs` → tests 33 / pass 33 / fail 0。
  - 负向对照：scanner 测试覆盖 verified/活跃载体/已归档载体不生成候选、缺仓库报错；adapter 测试覆盖 committed 无命令不记事件、no_executor 不耗尝试、abandoned/guard 消耗尝试并预算暂停。

## 3. 验证

- [x] 3.1 归档后主 spec 与回归
  - `openspec archive facet-goal-loop-drive -y` 后 `openspec validate goal-loop --type spec --strict` → `Specification 'goal-loop' is valid`（主 spec 9 requirements）；`openspec validate facet-goal-loop-drive --strict` 不再作为归档后判据。
  - 归档后复跑全套测试：`TIDE_ALLOW_PG_IN_TESTS=1 node --test ...` → tests 33 / pass 33 / fail 0；蓝图 `--strict` → OK — 6 story(ies), version 2。
- [x] 3.2 运行面：提交推送 gitee main，写 PG `tide.changes` 归档行，同步 local-wt / pump-wt，重启 `cloud.finddata.facet-broker` 后用真实 HTTP `/api/goal/loops` 与 observability 页面（Goal Loop 面板）及真实 CLI `facet goal scan --dry-run` / `drive --no-dispatch --work-backend memory` 做可见面复核。
  - 已推送 gitee main：`5bba4b1a8f`（rebase 到 `a51c56fce7` 后全部 33 测试 + OpenSpec/蓝图严格校验通过；pre-push lint 修复测试未使用导入后通过）。
  - 已同步 local-wt / pump-wt 7 个运行文件（`cmp` 全一致），并同步 local-wt `facet/web/dist/observability.html` 静态副本；`launchctl kickstart -k cloud.finddata.facet-broker` 后 `/api/health` → `{"ok":true,"service":"facet"}`。
  - 真实运行面复核：`curl /api/goal/loops?space=...` 返回 `goal-loop-api/1`，烟测 goal 的 `openRound.execution` 含 `workTaskId=goal-smoke-goal-loop-1798229062-r1-a1-c0`、`workState=pending`、`workSpace`；`/observability.html` 返回 200 且含 `目标驱动自迭代（Goal Loop）`/`refreshGoals`/`goalTable`；`facet goal scan --repo . --blueprint goal-driven-self-iteration --limit 3` 返回真实活跃 change 候选；`facet goal drive --work-backend memory --no-ci --local-command true` 输出 `goal-loop-drive/1` 的 `start_round`/`declare_work`/`waiting_work` 与 capabilitySet digest。烟测数据已从共享 `facet` 库清理（`goal_loops` 0 行）。
  - 已写入 PG `tide.changes`：`change_id=facet-goal-loop-drive`、`phase=archived`、`landed_sha=5bba4b1a8f...`。
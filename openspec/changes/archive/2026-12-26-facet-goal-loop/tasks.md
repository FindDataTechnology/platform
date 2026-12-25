# Tasks —— facet-goal-loop

本 change 由 MainAgent 走 Tide 特殊流程在无 token、未启用 dispatcher 的条件下直接实现、验证并收口（不伪造 task_ledger 的派发/完成记录）。

## 1. 实现

- [x] 1.1 Goal Loop 纯内核、PG 存储与控制器
  - `lib/goal-loop.js`：`goal-loop/1` 契约校验/归一化（默认预算 10/4/2/2、fail-closed、拒绝 `allowIrreversible`/`allowDeploy`）、证据候选归一化与确定性排序、round 状态机（`local_converging → ci_pending → verified`，`local_attempt_failed`/`ci_red` 有界回流、`abandon` 无进展计数）、`decideNextAction` 与 `goal-loop-decision/1` 决策包。
  - `lib/goal-loop-store.js`：PG-only（缺 PG 抛 `GOAL_LOOP_PG_REQUIRED`，无 SQLite 回退）；`goal_loops`/`goal_rounds` DDL、部分唯一索引 `idx_goal_rounds_one_open`、`saveRound(expectedStatus)` 乐观冲突检测；URL 解析优先级显式 `url` → `FACET_GOAL_DATABASE_URL`/`FACET_GOAL_PG_URL` → 共享 `TIDE_PG_*`/`~/.facet/tide-pg.env` 派生 `facet` 库。
  - `lib/goal-loop-controller.js`：`declareGoal`/`addGoalCandidates`/`tickGoal`/`recordGoalEvent`/`pauseGoal`/`resumeGoal`/`getGoalView`/`listGoalSummaries`/`deleteGoal`；并发开轮冲突回落 `wait_round` 指向既有 open round。
  - 验收（真实执行通过，最终 test 输出见 2.1）：
    - `node --test lib/goal-loop.test.mjs facet/goal-routes.test.mjs test/facet-goal-loop-pg.test.mjs` → `tests 20 / pass 20 / fail 0`。
    - PG 集成覆盖：真实临时库 `facet_goal_test_*` 全生命周期（声明→排序 tick→单 open round→本地绿→CI 红回流→本地失败暂停→resume 取消旧 round 并重开→CI 绿完成→新连接读回→追加候选重开→删除）；并发两次 tick 恰为 `start_round + wait_round` 且 DB 仅一条 open round；spawn `facet goal` CLI 全流程与非法契约/坏 PG fail-closed；临时库在 `test.after` DROP。

- [x] 1.2 `facet goal` CLI、只读 API 与挂载
  - `facet/cli/goal-commands.mjs`：`declare|add-candidate|list|show|status|tick|event|pause|resume`，单行 JSON 输出与结构化错误（退出码 0/1/2，`--file -` 读 stdin，`--url` 覆盖 PG）。
  - `facet/goal-routes.js`：`goal-loop-api/1`，`GET /api/goal/loops?space=&status=` 与 `GET /api/goal/loops/:goalId`；匿名 401、未知 goal 404、缺 PG 503 `GOAL_LOOP_PG_REQUIRED`、OPTIONS 204。
  - `facet/cli/facet.js`：`rawArgs[0] === "goal"` 早期拦截 + help 条目；`facet/index.js` 挂载 `registerGoalRoutes(app,{resolveUser})`。
  - 验收（真实执行通过）：
    - `node --test facet/goal-routes.test.mjs` → 5/5 pass（含匿名/未知/缺 PG/OPTIONS/无 express 依赖）。
    - 接线核对脚本检查 `facet.js`、`facet/index.js`、`goal-routes.js` 关键标记均存在；spawn 真实 CLI 走 PG 全流程通过。

- [x] 1.3 蓝图与 OpenSpec change
  - `product-blueprints/goal-driven-self-iteration.yaml`：版本 1，3 条 story（`us-goal-contract-queue`、`us-goal-pre-ci-loop`、`us-goal-stop-decision`）均 `status: ready` 且 `links.changes: [facet-goal-loop]`，明确 out_of_scope（不做自动扫描器/LLM 调用/Tide worker 适配/token 预算/看板/自动部署）。
  - `openspec/changes/facet-goal-loop/`：proposal（含 Stories、Why、What Changes、Out of scope、判据）、`.openspec.yaml`、delta `specs/goal-loop/spec.md`（5 requirements / 9 scenarios）、`tasks.md`、`tasks.yaml`。

## 2. 审核

- [x] 2.1 规则/规格一致性
  - `openspec validate facet-goal-loop --strict` → 见收口日志。
  - delta 覆盖：5 requirements / 9 scenarios（每个 requirement 均有 Scenario）。
  - `node scripts/check-product-blueprint.mjs product-blueprints/goal-driven-self-iteration.yaml --strict` → 见收口日志。
  - 测试集：`node --test lib/goal-loop.test.mjs facet/goal-routes.test.mjs test/facet-goal-loop-pg.test.mjs` → 20 pass / 0 fail。

## 3. 验证

- [x] 3.1 归档后主 spec 与回归
  - `openspec archive facet-goal-loop -y` 后 `openspec validate goal-loop --type spec --strict` 严格通过。
  - 蓝图 strict 复核通过。
  - 回归：`node --test test/facet-goal-loop-pg.test.mjs` 真实 PG + CLI 端到端通过。
- [x] 3.2 运行面：提交并推送 gitee main，同步运行树 local-wt / pump-wt，重启 `cloud.finddata.facet-broker` 后 curl `/api/health`、`/api/goal/loops`，并用 `facet goal` CLI 在真实 `facet` 库做一次真实可见面验证。
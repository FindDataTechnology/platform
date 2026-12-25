---
stories: [us-goal-contract-queue, us-goal-pre-ci-loop, us-goal-stop-decision]
lane: deep
---

# Proposal: facet-goal-loop — Facet 目标驱动自迭代控制面（Goal Loop）

## Stories

- us-goal-contract-queue
- us-goal-pre-ci-loop
- us-goal-stop-decision

## Why

用户希望 Tide/Facet 支持「下达一个目标后自动持续迭代」：人只给目标、边界和预算，AI 自己把软件细节补全；并且先在本地多 loop 收敛，再进 CI 做最终裁决。现有底座已经有 Tide 的 change 生命周期、独立验证与能力装配自迭代，但还缺**目标级控制面**：目标契约、证据候选排序、本地收敛/CI 回流的持久化状态机、以及预算/无进展时的自动停机与决策包。没有这层，持续迭代只能靠长提示词或人逐轮推动，容易无限 polish、重复造轮子、CI 攒大 diff 或失控烧额度。

## What Changes

1. **纯状态机内核 `lib/goal-loop.js`（goal-loop/1）**
   - 目标契约：`schema/goalId/space/title/objective/definitionOfDone/nonGoals/budget/autonomy/stopConditions/candidates/metadata`，缺字段与未知字段 fail-closed；`allowIrreversible` / `allowDeploy` 直接拒绝。
   - 候选归一化与确定性排序：`score = (value + riskReduction) / max(cost, 0.1)`，同分按价值、成本、id；已验证/已放弃候选不重复入选。
   - 轮次状态机 `local_converging → ci_pending → verified`：`local_attempt_failed` 多轮重试直到 `maxLocalAttemptsPerRound`；`ci_red` 回到 `local_converging` 并计入 `maxCiRetriesPerRound`；`ci_green` 才 verified；`abandon` 连续达到 `maxNoProgressRounds` 触发 no_progress；自动生成 `goal-loop-decision/1` 决策包。
2. **PG 持久化 `lib/goal-loop-store.js` + 控制器 `lib/goal-loop-controller.js`**
   - 共享 5432 实例的 `facet` 库建 `goal_loops` / `goal_rounds`（`FACET_GOAL_DATABASE_URL` 或共享 `TIDE_PG_*` 派生；无 SQLite 回退）。
   - `goal_rounds` 部分唯一索引保证同一 goal 至多一个 open round，并发 tick 冲突回落 `wait_round`。
   - 控制器提供 declare / add-candidate / tick / event / pause / resume / view / summary；resume 取消 paused round 后重开，给 completed 目标新增候选会自动激活。
3. **用户面：`facet goal` CLI + 只读 API**
   - `facet/cli/goal-commands.mjs` 注册 `declare|add-candidate|list|show|status|tick|event|pause|resume`，单行 JSON 输出与结构化错误。
   - `facet/goal-routes.js` 挂载 `GET /api/goal/loops?space=&status=` 与 `GET /api/goal/loops/:goalId`（匿名 401、未知 404、缺 PG 503）。
   - `facet/cli/facet.js` 早期拦截 `facet goal` 并补 help 条目；`facet/index.js` 挂载路由。
4. **产品蓝图与测试**
   - 新增 `product-blueprints/goal-driven-self-iteration.yaml`（v1，3 条 story 均 ready 并挂本 change）。
   - 新增 `lib/goal-loop.test.mjs`（纯函数/状态机 12 用例）、`facet/goal-routes.test.mjs`（读面 5 用例）、`test/facet-goal-loop-pg.test.mjs`（真实 PG 临时库控制器全流程 + spawn CLI 端到端 + 缺 PG fail-closed）。

## Out of scope

- 不做自动 gap scanner：v1 候选由调用方带证据写入，后续 change 再接入蓝图/测试/日志自动发现；
- 不直接调用 LLM/Tide worker：Tide 适配器上报事件另立接线 change；
- 不做 token/费用预算，只按轮次/本地尝试/CI 重试/无进展轮数控制；
- 不做 dashboard 可视化，只提供 CLI 与只读 JSON API；
- 不引入 SQLite 回退，不自动部署，不做不可逆自动操作。

## 判据

- `node --test lib/goal-loop.test.mjs facet/goal-routes.test.mjs test/facet-goal-loop-pg.test.mjs` 全绿（真实 PG 临时库覆盖 declare→并发/顺序 tick→local/CI 回流→pause/resume→completed→add-candidate 重开→删除，以及 spawn `facet goal` 全流程）；
- `openspec validate facet-goal-loop --strict` 通过；
- `node scripts/check-product-blueprint.mjs product-blueprints/goal-driven-self-iteration.yaml --strict` 通过；
- 归档后 `openspec validate goal-loop --type spec --strict` 通过，PG `tide.changes` 有归档行，运行树同步后 `GET /api/goal/loops` 返回真实 `goal-loop-api/1`。
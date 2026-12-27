# Delta for law-workbench-batch-review

## Purpose

锁定 `us-lw-batch-review` 故事的两条验收场景判据：`batch_review` 逐材料生成审查条目并受 120 格上限约束（超限截断并在 plan 说明），以及 `fmt=csv` 导出 BOM CSV 且数据行数与运行条目一致不丢行，作为 `law-workbench-batch-review-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: batch_review 逐材料生成审查条目并受 120 格上限约束
`law-bench-internal` 的 `batch_review` 运行（`src/workspace/run.py` 经 `POST /workspace/{id}/runs` / `POST /api/workspace/matters/{id}/runs` 路由触发）SHALL 为事项下每份材料生成一行审查条目并在 `result.batch` 标记 `true`；当 `材料数 × 问题数` 超过 `MAX_BATCH_CELLS=120` 时 MUST 截断到不超过 120 格，并在 `result.truncated=true` 与 plan 的「截断」步骤里说明上限与截断后材料数。

#### Scenario: N 份材料发起 batch_review 与超限截断
- **GIVEN** 事项下有 3 份材料（或 30 份材料 × 5 个问题 = 150 格）
- **WHEN** 经真实路由 `api_run(kind="batch_review")` 发起运行
- **THEN** 3 份×2 问题生成 3 行/6 条、`result.batch=true`、`truncated=false`，每份材料一行且每格状态 `ok`；30×5 触发截断，`result.truncated=true`、截断后为 24 行/120 格（不超过 120）且 plan 含 `step="截断"` 说明「单元格超过 120 个上限，仅审查前 24 份材料」

### Requirement: fmt=csv 导出 BOM CSV 且数据行数与运行条目一致
`GET /workspace/{id}/export?fmt=csv` SHALL 返回状态 200、`text/csv; charset=utf-8` 且正文以 UTF-8 BOM（`EF BB BF`）开头的 CSV；表头前五列 MUST 为 `材料,问题,结论,状态,引证核验`；每个运行条目（材料 × 问题单元格）MUST 对应一条数据行，回答含换行/逗号时也不丢行、不断行。

#### Scenario: 已有 batch_review 运行请求 fmt=csv
- **GIVEN** 事项下有 4 份材料并已存在一次 4×3=12 条目的 `batch_review` 运行（回答含换行与逗号）
- **WHEN** 经真实路由 `workspace_export(fmt="csv")` 请求导出
- **THEN** 返回 200 与 BOM 开头正文，CSV 表头含 `材料,问题,结论,状态,引证核验`，数据行数 12 与运行条目数一致，每个（材料, 问题）组合恰出现一次，每行 7 列且运行ID/运行类型列与运行一致

### Requirement: 故事场景判据以兄弟仓真实实现执行为证据
`scripts/test-law-workbench-batch-review.mjs` SHALL 通过 `scripts/law-workbench-batch-review-probe.py` 加载兄弟仓 `law-bench-internal` 的真实 `run.py` / `store.py` / 路由模块并以真实路由函数执行两场景判据；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-law-workbench-batch-review.mjs --story us-lw-batch-review --scenario acc-lw-batch-1` 与 `--scenario acc-lw-batch-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-lw-batch-review.acc-lw-batch-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出
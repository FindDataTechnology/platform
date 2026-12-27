---
lane: fix
stories:
  - us-lw-batch-review
---

# Change: law-workbench-batch-review-evidence

## Why

`us-lw-batch-review` 的实现已经落地在兄弟仓 `law-bench-internal`（`src/workspace/run.py` 的 `batch_review` 运行器与 `render_batch_csv`、`src/web/routes/workspace.py` 的 `fmt=csv` 导出，aa6dd68，2026-12-25 随法律域优化上线），但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的 `batch_review` / CSV 导出行为，不改既有故事正文与状态（不把故事标成 verified）。

## Stories

- `us-lw-batch-review` — 一次上传多份材料发起 batch_review，单次最多 120 格，结果可导出批量 csv。

## What Changes

- 在 `product-blueprints/law-workbench.yaml` 的 `us-lw-batch-review` 故事上登记 `links.changes: [law-workbench-batch-review-evidence]`，并追加蓝图 history v5。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 绑定两条验收场景 `acc-lw-batch-1` / `acc-lw-batch-2` 到可复跑探针。
- 新增 `scripts/test-law-workbench-batch-review.mjs` + `scripts/law-workbench-batch-review-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/run.py`、`src/workspace/store.py` 与 `src/web/routes/workspace.py`，以内存假 DB 驱动真实路由 `api_run` / `workspace_export` 执行 batch_review 与 fmt=csv 导出，对返回体逐条断言（不触网、不连库、不调真实 LLM、不编造审查结论）。
- 新增 `specs/law-workbench-batch-review/spec.md` 规格增量，锁住 `result.batch=true` / 120 格上限截断并在 plan 说明 / BOM CSV 行数与运行条目一致的口径与探针可执行证据。

## Non-goals

- 不改 `law-bench-internal` 的 `execute_run` / `render_batch_csv` / `workspace_export` 实现；
- 不改 `product-blueprints/law-workbench.yaml` 的既有故事正文与 ready 状态；
- 不在 `paas-tide` 重复实现工作台运行器或批量 CSV 导出。

## Impact

- 文档：`product-blueprints/law-workbench.yaml`、`openspec/changes/law-workbench-batch-review-evidence/*`。
- 测试：`scripts/test-law-workbench-batch-review.mjs`、`scripts/law-workbench-batch-review-probe.py`（依赖兄弟仓检出或 `LAW_BENCH_INTERNAL_ROOT`，缺失时探针报红而非放绿）。
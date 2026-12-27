# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/law-workbench.yaml` 为 `us-lw-batch-review` 登记 `links.changes: [law-workbench-batch-review-evidence]` 并追加蓝图 history v5（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/law-workbench-batch-review/spec.md`，以真实可跑命令声明覆盖 `acc-lw-batch-1` / `acc-lw-batch-2`
- [x] 1.3 新增 `scripts/test-law-workbench-batch-review.mjs` + `scripts/law-workbench-batch-review-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/run.py` / `store.py` / `src/web/routes/workspace.py`，以内存假 DB 驱动真实路由 `api_run` / `workspace_export`，断言 batch=true、120 格截断说明与 BOM CSV 行数一致

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-law-workbench-batch-review.mjs --story us-lw-batch-review --scenario acc-lw-batch-1` 与 `acc-lw-batch-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs law-workbench-batch-review-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/law-workbench.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 归档时合并 `specs/law-workbench-batch-review/spec.md` 到 `openspec/specs/law-workbench-batch-review/spec.md`，并确认 Goal Loop 扫描不再出现 `us-lw-batch-review` 缺口。
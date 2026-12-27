---
lane: fix
stories:
  - us-lw-deliverable-pack
---

# Change: law-workbench-deliverable-pack-evidence

## Why

`us-lw-deliverable-pack`（交付包与结构化导出）的实现已经落地在兄弟仓 `law-bench-internal`：`src/workspace/deliverable.py` 的 `build_delivery_zip` / `build_report_docx` / `build_citations_csv`（交付包含 审查报告.md/docx、引证清单.csv、修订稿.docx、批量审查.csv、manifest.json，manifest 每项带 size+sha256 与 summary 计数），以及 `src/web/routes/workspace.py` 的 `workspace_export` 路由（`?fmt=zip|md|docx|csv|docx-rev`、未知 fmt 400 列出可选格式、无审查运行 csv 404），aa6dd68，2026-12-25 随法律域优化上线。

但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap，两条验收场景 `acc-lw-pack-1` / `acc-lw-pack-2` 没有可复跑的判据。本 change 只补故事证据载体与可复跑场景判据，不改已经生效的交付包 / 导出行为，不改既有故事正文与状态（不把故事标成 verified）。

## Stories

- `us-lw-deliverable-pack` — 一键导出 zip（审查报告.md/docx、引证清单.csv、批量审查.csv、修订稿.docx、manifest.json），并单独导出 md/docx/csv。

## What Changes

- 在 `product-blueprints/law-workbench.yaml` 的 `us-lw-deliverable-pack` 故事上登记 `links.changes: [law-workbench-deliverable-pack-evidence]`，并追加蓝图 history v8（version 7 → 8）。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 绑定两条验收场景 `acc-lw-pack-1` / `acc-lw-pack-2` 到可复跑探针。
- 新增 `scripts/test-law-workbench-deliverable-pack.mjs` + `scripts/law-workbench-deliverable-pack-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/run.py`、`store.py`、`deliverable.py`、`revisions.py` 与 `src/web/routes/workspace.py`，以内存假 DB 驱动真实路由 `api_run` / `workspace_export` 执行审查运行与 zip/csv/md/docx 导出，逐条断言 zip 交付文件清单、manifest 的 size+sha256 与实际字节一致、summary 计数与实际落盘一致，以及 BOM CSV 表头、无运行 404、未知 fmt 400 列出可选格式（不触网、不连库、不调真实 LLM、不编造审查结论）。
- 新增 `specs/law-workbench-deliverable-pack/spec.md` 规格增量，锁住交付包 zip / manifest 完整性、summary 计数一致、CSV 导出与错误分支口径及探针可执行证据。

## Non-goals

- 不改 `law-bench-internal` 的 `build_delivery_zip` / `workspace_export` 实现；
- 不改 `product-blueprints/law-workbench.yaml` 的既有故事正文、acceptance 文本与 ready 状态（不标 verified）；
- 不在 `paas-tide` 重复实现工作台交付包或导出逻辑。

## Impact

- 文档：`product-blueprints/law-workbench.yaml`、`openspec/changes/law-workbench-deliverable-pack-evidence/*`。
- 测试：`scripts/test-law-workbench-deliverable-pack.mjs`、`scripts/law-workbench-deliverable-pack-probe.py`（依赖兄弟仓检出或 `LAW_BENCH_INTERNAL_ROOT` / `FD_LAW_BENCH_INTERNAL_ROOT`，缺失时探针报红而非放绿）。
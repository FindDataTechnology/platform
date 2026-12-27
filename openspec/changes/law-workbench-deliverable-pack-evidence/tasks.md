# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/law-workbench.yaml` 为 `us-lw-deliverable-pack` 登记 `links.changes: [law-workbench-deliverable-pack-evidence]` 并追加蓝图 history v8（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/law-workbench-deliverable-pack/spec.md`，以真实可跑命令声明覆盖 `acc-lw-pack-1` / `acc-lw-pack-2`
- [x] 1.3 新增 `scripts/test-law-workbench-deliverable-pack.mjs` + `scripts/law-workbench-deliverable-pack-probe.py`：真实加载兄弟仓 `law-bench-internal` 的 `src/workspace/{run,store,deliverable,revisions}.py` / `src/web/routes/workspace.py`，以内存假 DB 驱动真实路由 `api_run` / `workspace_export`，断言 zip 交付文件、manifest 每项 size+sha256 与 summary 实际计数一致，以及 BOM CSV 表头、无运行 404、未知 fmt 400 列出可选格式

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-law-workbench-deliverable-pack.mjs --story us-lw-deliverable-pack --scenario acc-lw-pack-1` 与 `acc-lw-pack-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs law-workbench-deliverable-pack-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/law-workbench.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 归档时合并 `specs/law-workbench-deliverable-pack/spec.md` 到 `openspec/specs/law-workbench-deliverable-pack/spec.md`，并确认 Goal Loop 扫描不再出现 `us-lw-deliverable-pack` 缺口。
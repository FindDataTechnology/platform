# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/law-workbench.yaml` 为 `us-lw-citation-verify` 登记 `links.changes: [law-workbench-citation-verify-evidence]` 并追加蓝图 history v6（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/law-workbench-citation-verify/spec.md`，以真实可跑命令声明覆盖 `acc-lw-cite-1` / `acc-lw-cite-2`
- [x] 1.3 新增 `scripts/test-law-workbench-citation-verify.mjs` + `scripts/law-workbench-citation-probe.py`：真实加载兄弟仓 `law-bench-internal`（工作台 `POST /api/workspace/citations/verify` 路由处理器 + `execute_run` / `summarize` / `render_markdown` / `build_report_docx` / `build_delivery_zip`）与 `fd-legal-search-mcp`（`authority_verify`），离线假数据源逐条断言 verdict 闭集、provenance 三件套、unverified 不猜测与风险提示段落

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-law-workbench-citation-verify.mjs --story us-lw-citation-verify --scenario acc-lw-cite-1` 与 `acc-lw-cite-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs law-workbench-citation-verify-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/law-workbench.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 归档时合并 `specs/law-workbench-citation-verify/spec.md` 到 `openspec/specs/law-workbench-citation-verify/spec.md`，并确认 Goal Loop 扫描不再出现 `us-lw-citation-verify` 缺口。
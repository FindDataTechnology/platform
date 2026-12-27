---
lane: fix
stories:
  - us-lw-citation-verify
---

# Change: law-workbench-citation-verify-evidence

## Why

`us-lw-citation-verify`（审查结论逐条附引证核验与风险提示）的实现已经落地在兄弟仓：

- `law-bench-internal`：`src/workspace/authority.py`（`verify_citations` 逐条 verdict + `as_of`）、`src/web/routes/workspace.py`（`POST /api/workspace/citations/verify`）、`src/workspace/run.py`（`execute_run` / `summarize` / `render_markdown`，摘要含「风险提示（引证核验）」）、`src/workspace/deliverable.py`（Word 报告 / 交付包 manifest 摘要）；
- `fd-legal-search-mcp`：`fd_legal_search_mcp/tools_authority.py` 的 MCP 工具 `authority_verify`（逐条 verdict + provenance 三件套 source/stable_id/as_of）。

但蓝图故事 `product-blueprints/law-workbench.yaml` 的 `us-lw-citation-verify` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap，两条验收场景 `acc-lw-cite-1` / `acc-lw-cite-2` 没有可复跑的判据。本 change 只补故事证据载体与可复跑场景判据，不改已经生效的实现，不改故事正文与 ready 状态（不把故事标成 verified）。

## Stories

- `us-lw-citation-verify` — 审查结论逐条附引证核验与风险提示（ok/warn/fail/unverified + provenance + 风险提示段落）。

## What Changes

- 在 `product-blueprints/law-workbench.yaml` 的 `us-lw-citation-verify` 故事上登记 `links.changes: [law-workbench-citation-verify-evidence]`，追加蓝图 history v6（version 5 → 6）。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 绑定两条验收场景 `acc-lw-cite-1` / `acc-lw-cite-2` 到可复跑探针。
- 新增 `scripts/test-law-workbench-citation-verify.mjs` + `scripts/law-workbench-citation-probe.py`：真实加载兄弟仓 `law-bench-internal` 的工作台引证核验路由处理器、`execute_run` / `summarize` / `render_markdown` / `build_report_docx` / `build_delivery_zip` 与 `fd-legal-search-mcp` 的 `authority_verify`；法规库用内存假连接、LLM 用假回答（不触网、不连库），对真实返回体逐条断言。
- 新增 `specs/law-workbench-citation-verify/spec.md` 规格增量，锁住 verdict 闭集 / provenance / unverified 不猜测、审查运行与导出报告的风险提示段落口径、探针可执行证据。

## Non-goals

- 不改 `law-bench-internal` / `fd-legal-search-mcp` 的实现与语料，不新增检索协议；
- 不改 `product-blueprints/law-workbench.yaml` 的故事正文、acceptance 文本与 ready 状态（不标 verified）；
- 不在 `paas-tide` 重复实现引证核验逻辑。

## Impact

- 文档：`product-blueprints/law-workbench.yaml`、`openspec/changes/law-workbench-citation-verify-evidence/*`。
- 测试：`scripts/test-law-workbench-citation-verify.mjs`、`scripts/law-workbench-citation-probe.py`（依赖兄弟仓检出或 `FD_LAW_BENCH_INTERNAL_ROOT` / `FD_LEGAL_SEARCH_MCP_ROOT`，缺失时探针报红而非放绿）。
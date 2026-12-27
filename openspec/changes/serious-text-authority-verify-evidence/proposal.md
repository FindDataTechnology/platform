---
lane: fix
stories:
  - us-st-authority-verify
---

# Change: serious-text-authority-verify-evidence

## Why

`us-st-authority-verify` 的实现已经落地在兄弟仓 `fd-legal-search-mcp`（`tools_authority.py` 的 MCP 第 11 个工具 `authority_verify`，2026-12-25 随法律域优化上线），但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap，场景证据链无法闭合。

本 change 只补故事证据载体与可复跑场景判据，不改已经生效的 `authority_verify` 行为，不改既有故事正文与状态（不把故事标成 verified）。

## Stories

- `us-st-authority-verify` — 一段文本里的法条与指导案例逐条核验现行状态（ok/warn/fail/unverified + provenance + summary 计数）。

## What Changes

- 在 `product-blueprints/serious-text.yaml` 的 `us-st-authority-verify` 故事上登记 `links.changes: [serious-text-authority-verify-evidence]`，并追加蓝图 history v8。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 绑定两条验收场景 `acc-st-auth-1` / `acc-st-auth-2` 到可复跑探针。
- 新增 `scripts/test-serious-text-authority-verify.mjs` + `scripts/authority-verify-probe.py`：真实加载兄弟仓 `fd-legal-search-mcp` 的 `fd_legal_search_mcp/tools_authority.py`，经 `register()` 注册的 `authority_verify` 工具以离线假 `law_db.laws` / `law_db.guide_cases` 数据源执行，对返回体逐条断言（不触网、不连库、不猜测）。
- 新增 `specs/serious-text-authority-verify/spec.md` 规格增量，锁住 verdict/provenance/fail/warn/unverified/summary 口径与探针可执行证据。

## Non-goals

- 不改 `fd-legal-search-mcp` 的 `tools_authority.py` 实现，不改 `law_db` / `guide_cases` 语料；
- 不改 `product-blueprints/serious-text.yaml` 的既有故事正文与 ready 状态；
- 不新增检索协议或在 `paas-tide` 重复实现引证核验逻辑。

## Impact

- 文档：`product-blueprints/serious-text.yaml`、`openspec/changes/serious-text-authority-verify-evidence/*`。
- 测试：`scripts/test-serious-text-authority-verify.mjs`、`scripts/authority-verify-probe.py`（依赖兄弟仓检出或 `FD_LEGAL_SEARCH_MCP_ROOT`，缺失时探针报红而非放绿）。
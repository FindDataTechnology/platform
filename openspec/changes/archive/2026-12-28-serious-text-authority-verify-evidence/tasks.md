# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-authority-verify` 登记 `links.changes: [serious-text-authority-verify-evidence]` 并追加蓝图 history v8（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/serious-text-authority-verify/spec.md`，以真实可跑命令声明覆盖 `acc-st-auth-1` / `acc-st-auth-2`
- [x] 1.3 新增 `scripts/test-serious-text-authority-verify.mjs` + `scripts/authority-verify-probe.py`：真实加载兄弟仓 `fd-legal-search-mcp` 的 `tools_authority.py` 并调用注册后的 `authority_verify`，离线假数据源断言 verdict/provenance/summary

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-serious-text-authority-verify.mjs --story us-st-authority-verify --scenario acc-st-auth-1` 与 `acc-st-auth-2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs serious-text-authority-verify-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 归档时合并 `specs/serious-text-authority-verify/spec.md` 到 `openspec/specs/serious-text-authority-verify/spec.md`，并确认 Goal Loop 扫描不再出现 `us-st-authority-verify` 缺口。
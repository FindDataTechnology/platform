# Tasks: securities-trading-story-evidence

## 1. 故事证据载体

- [x] 1.1 [implement / tide-implementer] 在 `product-blueprints/securities-trading.yaml` 为 `us-sec-account-summary` 登记 `links.changes: [securities-trading-story-evidence]` 并追加 history v4（status 保持 ready，不手改 verified）；新增 `acceptance.yaml`（2 条 `command-succeeds` 场景声明）与 `specs/securities-trading-evidence/spec.md`；`scripts/test-securities-trading-stories.mjs` 的 `acc-sec-1` / `acc-sec-2` 两条判据以 domains.json 真实回执、`PaperTradingBoardAdapter` 真读账户/持仓/成交端点与公开面同字段断言为证据源（不伪造线上调用结果）

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑 `node scripts/check-story-acceptance-decl.mjs securities-trading-story-evidence` → `2 scenario declaration(s) valid`；`node scripts/test-securities-trading-stories.mjs --story us-sec-account-summary --scenario acc-sec-1` 与 `--scenario acc-sec-2` 均退出 0（`pass`）；`openspec validate securities-trading-story-evidence --strict`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict` 通过

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-28-securities-trading-story-evidence/` 并把 `specs/securities-trading-evidence/spec.md` 合并进 `openspec/specs/securities-trading-evidence/spec.md`；故事保持 `ready`，由 Tide gate/verdict 按证据判定是否 `verified`，Goal Loop 扫描不再出现该 change 缺口。
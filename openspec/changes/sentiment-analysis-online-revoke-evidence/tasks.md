# Tasks

## 1. 故事证据载体

- [x] 1.1 复核既有真跑资产无需改动：`scripts/sentiment-revoke-probe.py`、`scripts/test-sentiment-analysis-stories.mjs` 的 `revokeProbe()` 与 `us-ss-economy-online-revoke.acc-ss-revoke-1` / `acc-ss-revoke-2` 映射、`market-annotations.json` 的 `revoke_score` / `list_scores` / `get_score` 注解口径（前序落地已入基线）
- [x] 1.2 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-economy-online-revoke.acc-ss-revoke-1` 与 `us-ss-economy-online-revoke.acc-ss-revoke-2`
- [x] 1.3 新增 `specs/sentiment-analysis-evidence/spec.md` 规格增量（两条场景的真跑判据 + 双侧登记）
- [x] 1.4 `product-blueprints/sentiment-analysis.yaml` 为 `us-ss-economy-online-revoke` 登记 `links.changes: [sentiment-analysis-online-revoke-evidence]`，version 12→13 并追加 history（`status: draft` 保持不变）
- [x] 1.5 新增 `tasks.yaml` 记录本 change 的 implement/verify 判据

## 2. 验证

- [x] 2.1 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-economy-online-revoke --scenario acc-ss-revoke-1` → `pass us-ss-economy-online-revoke.acc-ss-revoke-1`（exit 0）
- [x] 2.2 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-economy-online-revoke --scenario acc-ss-revoke-2` → `pass us-ss-economy-online-revoke.acc-ss-revoke-2`（exit 0）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-online-revoke-evidence` → 2 scenario declaration(s) valid
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/sentiment-analysis.yaml` → OK（16 story(ies), version 13）
- [x] 2.5 `openspec validate sentiment-analysis-online-revoke-evidence --strict` 通过；`node scripts/test-market-annotations.mjs` 通过；`git diff --check` 通过

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-29-sentiment-analysis-online-revoke-evidence/` 时把 `specs/sentiment-analysis-evidence/spec.md` 的增量合并进 `openspec/specs/sentiment-analysis-evidence/spec.md`；故事保持 `draft`，由 Tide gate/verdict 按场景证据判定状态，实时缺口扫描不再把 `us-ss-economy-online-revoke` 当无载体故事。
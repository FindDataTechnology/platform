# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/sentiment-correction-feedback-probe.py`：真跑兄弟仓 `fd-sentiment` 真实 MCP 工具面（`score_document` / `submit_correction` / `list_corrections` / `review_correction` / `get_score`，临时 SQLite、FakeLLM），覆盖 `acc-ss-corr-1` 与 `acc-ss-corr-2`
- [x] 1.2 `scripts/test-sentiment-analysis-stories.mjs` 新增 `sentToolBrief()` / `correctionProbe()` 与 `us-ss-correction-feedback.acc-ss-corr-1` / `acc-ss-corr-2` 检查映射（含 market-annotations 登记口径断言）
- [x] 1.3 `market-annotations.json` 登记 `submit_correction` / `list_corrections` / `review_correction` 工具注解；更新 `get_score` 注解声明带回关联纠错 `corrections` / `correction_count` 与处理状态
- [x] 1.4 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-correction-feedback.acc-ss-corr-1` 与 `us-ss-correction-feedback.acc-ss-corr-2`
- [x] 1.5 新增 `specs/sentiment-analysis-evidence/spec.md` 规格增量（两条场景的真跑判据 + 双侧登记）
- [x] 1.6 `product-blueprints/sentiment-analysis.yaml` 为 `us-ss-correction-feedback` 登记 `links.changes: [sentiment-analysis-correction-feedback-evidence]`，version 11→12 并追加 history（`status: draft` 保持不变）
- [x] 1.7 新增 `tasks.yaml` 记录本 change 的 implement/verify 判据

## 2. 验证

- [x] 2.1 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-correction-feedback --scenario acc-ss-corr-1` → `pass us-ss-correction-feedback.acc-ss-corr-1`（exit 0）
- [x] 2.2 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-correction-feedback --scenario acc-ss-corr-2` → `pass us-ss-correction-feedback.acc-ss-corr-2`（exit 0）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-correction-feedback-evidence` → 2 scenario declaration(s) valid
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/sentiment-analysis.yaml` → OK（16 story(ies), version 12）
- [x] 2.5 `openspec validate sentiment-analysis-correction-feedback-evidence --strict` 通过；`node scripts/test-market-annotations.mjs` 通过；`git diff --check` 通过

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-29-sentiment-analysis-correction-feedback-evidence/` 时把 `specs/sentiment-analysis-evidence/spec.md` 的增量合并进 `openspec/specs/sentiment-analysis-evidence/spec.md`；故事保持 `draft`，由 Tide gate/verdict 按场景证据判定状态，实时缺口扫描不再把 `us-ss-correction-feedback` 当无载体故事。
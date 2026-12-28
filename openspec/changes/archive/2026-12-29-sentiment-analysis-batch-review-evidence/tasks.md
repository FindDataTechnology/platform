# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/sentiment-batch-review-probe.py`：真跑兄弟仓 `fd-sentiment` 真实 MCP 工具面（`score_batch` / `list_score_batches` / `get_score_batch` / `list_scores` / `score_document`）与真实 ASGI `/review` 路由（临时 SQLite、FakeLLM、Starlette TestClient），覆盖 `acc-ss-review-1` 与 `acc-ss-review-2`
- [x] 1.2 `scripts/test-sentiment-analysis-stories.mjs` 新增 `batchReviewProbe()` 与 `us-ss-batch-review.acc-ss-review-1` / `acc-ss-review-2` 检查映射（含登记口径断言：market-annotations 与两份 domains.json）
- [x] 1.3 `market-annotations.json` 登记 `list_score_batches` / `get_score_batch` 工具注解；`list_scores` 声明 `batch_id` 过滤与「时间窗筛选是独立维度、不冒充按批次回查」
- [x] 1.4 `web/public/domains.json` 与 `facet/web/public/domains.json` 同步登记 sentiment 能力可在 `/review` 回查页按批次分组分页浏览、用 `batch_id` 整批取回
- [x] 1.5 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-batch-review.acc-ss-review-1` 与 `us-ss-batch-review.acc-ss-review-2`
- [x] 1.6 新增 `specs/sentiment-analysis-evidence/spec.md` 规格增量（两条场景的真跑判据 + 双侧登记）
- [x] 1.7 `product-blueprints/sentiment-analysis.yaml` 为 `us-ss-batch-review` 登记 `links.changes: [sentiment-analysis-batch-review-evidence]`，version 10→11 并追加 history（`status: draft` 保持不变）
- [x] 1.8 新增 `tasks.yaml` 记录本 change 的 implement/verify 判据

## 2. 验证

- [x] 2.1 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-review --scenario acc-ss-review-1` → `pass us-ss-batch-review.acc-ss-review-1`（exit 0）
- [x] 2.2 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-review --scenario acc-ss-review-2` → `pass us-ss-batch-review.acc-ss-review-2`（exit 0）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-batch-review-evidence` → 2 scenario declaration(s) valid
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/sentiment-analysis.yaml` → OK（16 story(ies), version 11）
- [x] 2.5 `openspec validate sentiment-analysis-batch-review-evidence --strict` 通过；`node scripts/test-market-annotations.mjs` 与 domains.json 相关检查通过；`git diff --check` 通过

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-29-sentiment-analysis-batch-review-evidence/` 时把 `specs/sentiment-analysis-evidence/spec.md` 的增量合并进 `openspec/specs/sentiment-analysis-evidence/spec.md`；故事保持 `draft`，由 Tide gate/verdict 按场景证据判定状态，实时缺口扫描不再把 `us-ss-batch-review` 当无载体故事。
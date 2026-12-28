# Tasks

## 1. 故事证据载体

- [x] 1.1 核验既有实现与探针：`scripts/sentiment-batch-progress-probe.py`（驱动兄弟仓 `fd-sentiment` 真实批量队列与 `get_task_status` MCP 工具面，临时 SQLite、FakeLLM 只替换模型客户端）与 `scripts/test-sentiment-analysis-stories.mjs` 的 `us-ss-batch-progress.acc-ss-prog-1` / `acc-ss-prog-2` 映射均在基线，无需重写
- [x] 1.2 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-batch-progress.acc-ss-prog-1` 与 `us-ss-batch-progress.acc-ss-prog-2`
- [x] 1.3 新增 `specs/sentiment-analysis-evidence/spec.md` 规格增量（进度计数单调递增与完成后只读轮询两条场景判据 + 双侧登记）
- [x] 1.4 `product-blueprints/sentiment-analysis.yaml` 为 `us-ss-batch-progress` 登记 `links.changes: [sentiment-analysis-batch-progress-evidence]`，version 9→10 并追加 history（`status: draft` 保持不变）
- [x] 1.5 新增 `tasks.yaml` 记录本 change 的 implement/verify 判据

## 2. 验证

- [x] 2.1 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-progress --scenario acc-ss-prog-1` → `pass us-ss-batch-progress.acc-ss-prog-1`（exit 0）
- [x] 2.2 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-progress --scenario acc-ss-prog-2` → `pass us-ss-batch-progress.acc-ss-prog-2`（exit 0）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-batch-progress-evidence` → 2 scenario declaration(s) valid
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/sentiment-analysis.yaml` → OK（16 story(ies), version 10）
- [x] 2.5 `openspec validate sentiment-analysis-batch-progress-evidence --strict` 通过；`git diff --check` 通过

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-29-sentiment-analysis-batch-progress-evidence/` 时把 `specs/sentiment-analysis-evidence/spec.md` 的增量合并进 `openspec/specs/sentiment-analysis-evidence/spec.md`；故事保持 `draft`，由 Tide gate/verdict 按场景证据判定状态，实时缺口扫描不再把 `us-ss-batch-progress` 当无载体故事。
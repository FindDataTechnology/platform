# Tasks

## 1. 故事证据载体

- [x] 1.1 复核基线既有 `scripts/sentiment-retention-policy-probe.py`（真跑兄弟仓 fd-sentiment 的真实 MCP 工具面 `get_retention_policy` / `score_document` / `score_batch` / `get_score` / `list_scores` / `list_score_batches` / `get_score_batch` / `get_task_status` / `export_score_batch`，临时 SQLite、不触网、FakeLLM 仅替换模型客户端，并核对 `/review` 渲染输出）与 `scripts/test-sentiment-analysis-stories.mjs` 的 `us-ss-retention-policy.acc-ss-ret-1` / `acc-ss-ret-2` 场景映射（含 market-annotations 与两份 domains.json 声明锚点校验）
- [x] 1.2 恢复 `web/public/domains.json` 与 `facet/web/public/domains.json` 的 sentiment 能力描述中在 3f748ef8c3 被覆盖回落的文本保留策略与 `persist_text` 说明（acc-ss-ret-1 判据锚点）
- [x] 1.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-retention-policy.acc-ss-ret-1` 与 `us-ss-retention-policy.acc-ss-ret-2`
- [x] 1.4 新增 `specs/sentiment-analysis-evidence/spec.md` 规格增量（两条场景的真跑判据 + 双侧登记）
- [x] 1.5 `product-blueprints/sentiment-analysis.yaml` 为 `us-ss-retention-policy` 登记 `links.changes: [sentiment-analysis-retention-policy-evidence]`，version 16→17 并追加 history（`status: draft` 保持不变）
- [x] 1.6 新增 `tasks.yaml` 记录本 change 的 implement/verify 判据

## 2. 验证

- [x] 2.1 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-retention-policy --scenario acc-ss-ret-1` → `pass us-ss-retention-policy.acc-ss-ret-1`（exit 0）
- [x] 2.2 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-retention-policy --scenario acc-ss-ret-2` → `pass us-ss-retention-policy.acc-ss-ret-2`（exit 0）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-retention-policy-evidence` → 2 scenario declaration(s) valid
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/sentiment-analysis.yaml` → OK（16 story(ies), version 17）
- [x] 2.5 `openspec validate sentiment-analysis-retention-policy-evidence --strict` 通过；`git diff --check` 通过

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-29-sentiment-analysis-retention-policy-evidence/` 时把 `specs/sentiment-analysis-evidence/spec.md` 的增量合并进 `openspec/specs/sentiment-analysis-evidence/spec.md`；故事保持 `draft`，由 Tide gate/verdict 按场景证据判定状态，实时缺口扫描不再把 `us-ss-retention-policy` 当无载体故事。
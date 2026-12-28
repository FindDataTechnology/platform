# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/sentiment-gold-eval-probe.py`：真跑兄弟仓 fd-sentiment 的真实 MCP 工具面 `run_evaluation` / `compare_evaluations`（临时 SQLite、不触网、FakeLLM 仅替换模型客户端），直连 SQLite 核对 `eval_runs` 落库原始行
- [x] 1.2 修改 `scripts/test-sentiment-analysis-stories.mjs`：新增 `goldEvalProbe()` 并注册 `us-ss-gold-eval.acc-ss-eval-1` / `acc-ss-eval-2` 场景检查（含 market-annotations 注解与 market-catalog 描述锚点校验）
- [x] 1.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-gold-eval.acc-ss-eval-1` 与 `us-ss-gold-eval.acc-ss-eval-2`
- [x] 1.4 新增 `specs/sentiment-analysis-evidence/spec.md` 规格增量（两条场景的真跑判据 + 双侧登记）
- [x] 1.5 `product-blueprints/sentiment-analysis.yaml` 为 `us-ss-gold-eval` 登记 `links.changes: [sentiment-analysis-gold-eval-evidence]`，version 13→14 并追加 history（`status: draft` 保持不变）
- [x] 1.6 新增 `tasks.yaml` 记录本 change 的 implement/verify 判据

## 2. 验证

- [x] 2.1 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-gold-eval --scenario acc-ss-eval-1` → `pass us-ss-gold-eval.acc-ss-eval-1`（exit 0）
- [x] 2.2 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-gold-eval --scenario acc-ss-eval-2` → `pass us-ss-gold-eval.acc-ss-eval-2`（exit 0）
- [x] 2.3 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-gold-eval-evidence` → 2 scenario declaration(s) valid
- [x] 2.4 `node scripts/check-product-blueprint.mjs --strict product-blueprints/sentiment-analysis.yaml` → OK（16 story(ies), version 14）
- [x] 2.5 `openspec validate sentiment-analysis-gold-eval-evidence --strict` 通过；`node scripts/test-market-annotations.mjs` 通过；`git diff --check` 通过

## Workflow follow-up

- 归档到 `openspec/changes/archive/2026-12-29-sentiment-analysis-gold-eval-evidence/` 时把 `specs/sentiment-analysis-evidence/spec.md` 的增量合并进 `openspec/specs/sentiment-analysis-evidence/spec.md`；故事保持 `draft`，由 Tide gate/verdict 按场景证据判定状态，实时缺口扫描不再把 `us-ss-gold-eval` 当无载体故事。
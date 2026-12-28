---
lane: fix
stories:
  - us-ss-retention-policy
---

# Change: sentiment-analysis-retention-policy-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-retention-policy`（待评分文本的保留期有明文与默认值，当前 `status: draft`）实现与真跑探针已经落地（`scripts/sentiment-retention-policy-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的 `us-ss-retention-policy.acc-ss-ret-1` / `acc-ss-ret-2` 映射均在基线），但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为，补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双侧登记；恢复两份 `domains.json` 的 sentiment 能力描述里「文本保留策略可机读（get_retention_policy）……persist_text=false 不落库」声明（该段在 3f748ef8c3 领域整合提交中被覆盖回落，导致 acc-ss-ret-1 判据失败）。不重复实现或重构兄弟仓 `fd-sentiment` 的保留策略工具，也不把故事 `status` 手改成 verified。

## Stories

- `us-ss-retention-policy` — 待评分文本的保留期有明文与默认值（r-analyst / r-eval）。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-retention-policy.acc-ss-ret-1` 与 `us-ss-retention-policy.acc-ss-ret-2`，target 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-retention-policy --scenario <id>`，expect 为 `pass`。
2. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-retention-policy` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
3. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-retention-policy` 登记 `links.changes: [sentiment-analysis-retention-policy-evidence]`，version 16→17 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 恢复 `web/public/domains.json` 与 `facet/web/public/domains.json` 的 sentiment 能力 `description` / `description_en` 中的文本保留策略与 `persist_text` 说明（与 pkt-100 原句一致），使 acc-ss-ret-1 的声明锚点判据重新通过。
5. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-ss-ret-1`（任一提交入口 → 查看文本保留策略 → 返回明确的保留期与是否落库的说明，可机读而不只文档页）：探针经真实 MCP 工具面调用 `get_retention_policy`（临时 SQLite、不触网、仅 FakeLLM 替换模型客户端），断言返回 `default_persist_text=true`、`default_retention_days` 为正整数（365）、`retention_clock=scored_at`、`persist_text_parameter=persist_text`、`submission_entries` 覆盖 `score_document`/`score_batch`、`stored_behavior`（`text_stored=true`、`retention_days=365`）与 `not_stored_behavior`（`text_stored=false`、`retention_days=0`、note 含「原文」处置）以及 `lookup_surfaces` 覆盖 `get_score`/`list_scores`/`get_score_batch`/`export_score_batch`/`get_task_status`/`/review`；并验证两个提交入口都接受 `persist_text`：默认 `score_document` 返回原文且 `text_stored=true`、`text_retention_days=365`、带 `text_expires_at`，`persist_text=false` 仍返回 score 与 evidence_spans、`text=null`、`text_stored=false`、`text_retention_days=0`、`text_expires_at=null`；`score_batch` 行级 `persist_text=false` 与默认落库记录标记同理且与策略一致。
- `acc-ss-ret-2`（声明为不落库的提交请求 → 提交并完成评分 → 评分结果可返回，原文不出现在后续任何回查面）：探针以 `score_batch`（行级 + 顶层 `persist_text=false`，保留默认落库对照 `st-1`）与 `score_document(persist_text=false)` 提交并完成评分，断言不落库条目的 score/evidence_spans 照常返回且 `text=null`/`text_stored=false`；直连临时 SQLite 断言 `scores.text IS NULL`、`task_items.result_json` 不含原文；在 `get_score`、`list_scores`（按批次与全量）、`list_score_batches`、`get_score_batch`、`get_task_status`、`export_score_batch`（json/csv）与 `/review` 的 `render_batch_detail` 页面逐一断言任何回查面都不出现该原文，同时默认落库对照记录仍可完整取回全文。

## 非目标

- 不修改兄弟仓 `fd-sentiment` 的实现，不重写 `scripts/sentiment-retention-policy-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的既有判据（只核验并作为证据源引用）。
- 不改 `market-annotations.json` 的 `get_retention_policy` / `score_document` / `score_batch` 注解文案（已在基线并通过 `test-market-annotations`），不改其他 sentiment-analysis 故事。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-retention-policy-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 17 / history）、`web/public/domains.json`、`facet/web/public/domains.json`。
- 验证：沿用既有 `scripts/sentiment-retention-policy-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs`（无探针/测试脚本改动）。
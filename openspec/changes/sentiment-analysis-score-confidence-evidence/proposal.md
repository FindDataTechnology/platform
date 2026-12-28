---
lane: fix
stories:
  - us-ss-score-confidence
---

# Change: sentiment-analysis-score-confidence-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-score-confidence`（每条评分带置信度读数，低置信单独可查，当前 `status: draft`）实现与真跑探针已经落地（`scripts/sentiment-score-confidence-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的 `us-ss-score-confidence.acc-ss-conf-1` / `acc-ss-conf-2` 映射，2026-12-28 pkt-163 落地），但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 的实时缺口扫描因此持续把它列为 story gap。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为，补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双侧登记，不重复实现或重构兄弟仓 `fd-sentiment` 的评分/纠错工具，也不把故事 `status` 手改成 verified。

## Stories

- `us-ss-score-confidence` — 每条评分带置信度读数，低置信单独可查（r-analyst / r-eval）。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-score-confidence.acc-ss-conf-1` 与 `us-ss-score-confidence.acc-ss-conf-2`，target 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-score-confidence --scenario <id>`，expect 为 `pass`。
2. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 us-ss-score-confidence 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
3. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-score-confidence` 登记 `links.changes: [sentiment-analysis-score-confidence-evidence]`，version 7→8 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-ss-conf-1`（一次批量评分 → 读取评分结果 → 每条含置信度读数且可按阈值过滤出低置信子集，条数与全量过滤一致）：`scripts/sentiment-score-confidence-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面（`score_batch` / `list_scores` / `get_score`，临时 SQLite、FakeLLM 只替换模型客户端），5 条不同 confidence（含恰等于阈值 0.75 的边界条）批量评分后，`list_scores` 每条含 `text/score/source/batch_id` 与 `confidence` 读数；`confidence_below=0.75` 严格小于过滤出低置信子集 3 条（`c-low-1`/`c-low-2`/`c-low-3`），与全量按同一阈值客户端过滤的条数/集合一致，分页合计一致，越界阈值报 `invalid_input`。
- `acc-ss-conf-2`（低置信子集 → 提交人工复核结论 → 复核结论落进纠错队列，原评分不被改写）：对低置信子集逐条调用 `submit_correction`，3 条均 `created=true` / `queue=corrections` / `status=pending` 且可按 `score_id` 关联；`list_corrections` 的 pending 队列与提交回执一一对应；`review_correction` 处置一条 `accepted` 只改纠错状态；复核后 `list_scores` / `get_score` 的 `confidence`/`score`/`band` 逐条不变，直连临时 SQLite 的 `scores` 原始行逐列不变、条数不变、模型调用次数保持 5 次。

## 非目标

- 不修改兄弟仓 `fd-sentiment` 的实现、不重写 `scripts/sentiment-score-confidence-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的既有判据（只核验并作为证据源引用）。
- 不改 `market-annotations.json` 的 `list_scores` 注解文案，不改其他 sentiment-analysis 故事。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-score-confidence-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 8 / history）。
- 验证：沿用既有 `scripts/sentiment-score-confidence-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs`（无代码改动）。
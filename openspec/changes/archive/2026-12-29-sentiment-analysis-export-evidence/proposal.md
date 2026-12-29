---
lane: fix
stories:
  - us-ss-export
---

# Change: sentiment-analysis-export-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-export`（评分结果整批导出，带逐条来源，当前 `status: draft`）的实现与真跑探针已经在基线落地（`scripts/sentiment-export-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的 `us-ss-export.acc-ss-exp-1` / `acc-ss-exp-2` 映射，以及 `market-annotations.json` 的 `export_score_batch` 注解，sprint-20261228-073803 pkt-027 落地），但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为，补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双侧登记，不重复实现或重构兄弟仓 `fd-sentiment` 的整批导出工具，也不把故事 `status` 手改成 verified。

## Stories

- `us-ss-export` — 评分结果整批导出，带逐条来源（r-analyst / r-reviewer）。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-export.acc-ss-exp-1` 与 `us-ss-export.acc-ss-exp-2`，target 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-export --scenario <id>`，expect 为 `pass`。
2. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-export` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
3. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-export` 登记 `links.changes: [sentiment-analysis-export-evidence]`，version 17→18 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-ss-exp-1`（某批次已完成，`list_scores` 每条含 text/score/source/batch_id → 请求导出该批次 → 产物为结构化格式，条数与 batch 完成计数一致，每条带 source）：`scripts/sentiment-export-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实整批导出实现（`score_batch` / `list_scores` / `get_task_status` / `get_score_batch` / `export_score_batch` 全部走真实 MCP 工具面，临时 SQLite、不触网，仅以 FakeLLM 替身返回合法 score 与逐字 `evidence_spans`）。先以 4 条不同 `source`（weibo / cninfo / news-wire / xueqiu）的评论提交 `score_batch` 并确认任务 `completed`、完成计数 `ok=4`；断言 `list_scores(batch_id=)` 与 `get_score_batch` 每条含原文 `text`、`score`、`source`、`batch_id` 与 `evidence_spans`/`as_of`；再调用 `export_score_batch` 分别导出 CSV / JSONL / JSON 三种结构化格式，解析文件内容后断言 `row_count` 与 `batch_score_count` 均等于批次完成计数 4，逐条含 `text`/`score`/`source`/`batch_id` 且每条 `source` 非空并与原文一致；全程导出与列表只读（零新增模型调用、评分记录逐条不变）。
- `acc-ss-exp-2`（批次不存在 → 请求导出 → 明确返回未找到，不产出空文件冒充成功）：先落一个真实批次作为对照，再对不存在的 `batch_id` 调用 `export_score_batch`；断言返回 `found=false`、`not_found=true`、`error=not_found`、回显 `batch_id` 且 `message` 含明确未找到说明（「不存在」/「not found」）；不得出现 `content` / `filename` / `row_count` / `sha256` / `mime_type` / `items` 等任何可被当作导出产物的字段；该请求不调用模型；已有批次仍可正常导出。

## 非目标

- 不修改兄弟仓 `fd-sentiment` 的实现、不重写 `scripts/sentiment-export-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的既有判据（只核验并作为证据源引用）。
- 不改 `market-annotations.json` 的 `export_score_batch` 注解文案，不改其他 sentiment-analysis 故事。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-export-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 18 / history）。
- 验证：沿用既有 `scripts/sentiment-export-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs`（无代码改动）。
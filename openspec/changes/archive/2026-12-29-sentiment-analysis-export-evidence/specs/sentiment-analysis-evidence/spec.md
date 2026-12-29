# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图 `us-ss-export`（评分结果整批导出，带逐条来源——分析师希望把一个批次的评分导出为结构化文件（含 text、score、source、batch_id），让分析结论能落进报告与表格，不用手工抄）的验收证据契约：以 `scripts/sentiment-export-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的真实整批导出实现（`score_batch` / `list_scores` / `get_task_status` / `get_score_batch` / `export_score_batch` 经真实 MCP 工具面，临时 SQLite、不触网，FakeLLM 仅替换模型客户端）；批次已完成时导出为 CSV / JSONL / JSON 结构化文件，条数与批次完成计数一致且每条带非空 `source`；批次不存在时明确返回 `found=false` / `error=not_found` 且不产出空文件冒充成功；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 整批导出以真实 export_score_batch 输出的结构化文件为证据源
sentiment-analysis 蓝图的 `us-ss-export` SHALL 以 `scripts/sentiment-export-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的 `export_score_batch` 与 `list_scores` / `get_score_batch` / `score_batch` / `get_task_status` MCP 工具面输出为证据对象：临时 SQLite 落库、不触网、仅以 FakeLLM 替身替换模型客户端；批次已完成时导出 MUST 为结构化格式（CSV / JSONL / JSON 可解析），条数 MUST 与批次完成计数一致，每条 MUST 带 `text` / `score` / `source` / `batch_id` 且 `source` 非空。

#### Scenario: 批次完成后导出结构化文件，条数等于完成计数且每条带 source
- **GIVEN** 一个经 `score_batch` 落库并 `get_task_status` 确认 `completed` 的批次（4 条不同 `source` 的评论，完成计数 `ok=4`），且 `list_scores(batch_id=)` 每条含 `text`/`score`/`source`/`batch_id`
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-export --scenario acc-ss-exp-1`
- **THEN** 退出 0 并输出 `pass us-ss-export.acc-ss-exp-1`：`export_score_batch` 返回 `found=true`、`batch_id` 回显、`row_count=4`、`batch_score_count=4` 与文件 `content`；CSV 解析出 4 行且表头含 `text`/`score`/`source`/`batch_id`，JSONL 4 行、JSON 4 项均逐条带四字段；每条 `text`/`score`/`source`/`batch_id` 与原文及 `list_scores` 一致且 `source` 非空；导出与列表全程只读，零新增模型调用、评分记录逐条不变

### Requirement: 导出不存在批次时明确返回未找到且不产出空文件
sentiment-analysis 蓝图的 `us-ss-export` SHALL 以真实 `export_score_batch` MCP 输出证明「批次不存在」的语义：对不存在的 `batch_id` 请求导出 MUST 明确返回 `found=false` / `error=not_found` 与说明，MUST NOT 产出 `content` / `filename` / `row_count` 等空文件字段冒充成功，也 MUST NOT 触发模型调用或影响已有批次的导出。

#### Scenario: 批次不存在：明确返回未找到，不产出空文件冒充成功
- **GIVEN** 库中已有一个真实批次作为对照，`batch_id=batch-does-not-exist-404` 不存在
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-export --scenario acc-ss-exp-2`
- **THEN** 退出 0 并输出 `pass us-ss-export.acc-ss-exp-2`：`export_score_batch` 返回 `found=false`、`not_found=true`、`error=not_found`、回显 `batch_id` 且 `message` 含明确未找到说明；返回体不含 `content`/`filename`/`row_count`/`sha256`/`mime_type`/`items`；该请求不调用模型；已有批次仍正常导出 2 条

### Requirement: us-ss-export 场景声明与蓝图双侧登记
`sentiment-analysis-export-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-export` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-ss-export 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-export-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-export.acc-ss-exp-1`、`us-ss-export.acc-ss-exp-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-export` 的 `links.changes` 含 `sentiment-analysis-export-evidence`，且 `status` 仍为 draft
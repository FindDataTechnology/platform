# sentiment-analysis-evidence Specification

## Purpose
sentiment-analysis 蓝图故事的验收证据口径：每条故事场景 MUST 以仓内可执行的真实探针与命令输出为证据源（真实文件、真实 MCP 工具面与临时 SQLite 落盘、不触网），能力缺失或判据不满足时具名报红。当前覆盖 4 条 ready 故事的真实锚验收，以及 `us-ss-score-confidence`（每条评分带置信度读数、低置信子集可查、提交人工复核结论进入纠错队列且原评分不被改写）的两条场景证据；声明见 `acceptance.yaml`，蓝图侧以 `links.changes` 双侧登记。

## Requirements

### Requirement: sentiment-analysis 故事的验收以真实锚为证据源

sentiment-analysis 的 4 条 ready 故事 SHALL 以仓内真实文件与命令输出为证据对象；
每条场景判据 MUST 可执行；能力缺失时 MUST 报红。

#### Scenario: 场景判据可执行
- **WHEN** 运行 scripts/test-sentiment-analysis-stories.mjs 的任一声明场景
- **THEN** 退出 0（pass 或具名 fail），无 TODO 桩残留

### Requirement: us-ss-score-confidence 以置信度读数与低置信复核的真实 MCP 输出为证据源
sentiment-analysis 蓝图的 `us-ss-score-confidence` SHALL 以本仓 `scripts/sentiment-score-confidence-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的 MCP 工具面输出为证据对象：临时 SQLite 落库、不触网、仅以 FakeLLM 替身替换模型客户端；每条评分记录 MUST 带 `confidence` 读数（含 `text/score/source/batch_id`），`list_scores` MUST 支持按 `confidence_below` 严格小于阈值过滤出低置信子集且条数与全量过滤一致，越界阈值 MUST 报 `invalid_input`；低置信子集提交人工复核结论 MUST 落进纠错队列（`queue=corrections`、`status=pending`、可关联 `score_id`）且原评分记录 MUST NOT 被改写或重打分。

#### Scenario: 批量评分逐条带置信度读数且可按阈值过滤低置信子集
- **GIVEN** 5 条不同 confidence（0.42/0.55/0.74/0.75/0.91，含恰等于阈值 0.75 的边界条）的批量评分
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-score-confidence --scenario acc-ss-conf-1`
- **THEN** 退出 0 并输出 `pass us-ss-score-confidence.acc-ss-conf-1`：`score_batch` 5 条全 ok，每条记录含 `confidence` 读数与 `text/score/source/batch_id`；`list_scores(confidence_below=0.75)` 严格小于过滤出 3 条低置信子集（`c-low-1`/`c-low-2`/`c-low-3`，边界条 `c-edge` 不入选），条数与集合同全量按同一阈值客户端过滤一致，分页合计一致，`get_score` 同样带 `confidence`，`confidence_below=0` 返回空子集、`1.5` 报 `invalid_input`

#### Scenario: 低置信子集提交人工复核结论进入纠错队列且原评分不被改写
- **GIVEN** 上一步按阈值过滤出的低置信子集（3 条）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-score-confidence --scenario acc-ss-conf-2`
- **THEN** 退出 0 并输出 `pass us-ss-score-confidence.acc-ss-conf-2`：逐条 `submit_correction` 均 `created=true`/`queue=corrections`/`status=pending` 且 `score_id` 对应低置信条目；pending 队列与提交回执一一对应，`review_correction` 处置一条 `accepted` 只改纠错状态；复核后低置信子集成员与 `confidence`/`score`/`band`/`text`/`source`/`batch_id` 逐条不变，临时 SQLite 的 `scores` 原始行逐列不变、条数不变、模型调用次数保持 5 次

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-score-confidence-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-score-confidence.acc-ss-conf-1`、`us-ss-score-confidence.acc-ss-conf-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-score-confidence` 的 `links.changes` 含 `sentiment-analysis-score-confidence-evidence`，且 `status` 仍为 draft

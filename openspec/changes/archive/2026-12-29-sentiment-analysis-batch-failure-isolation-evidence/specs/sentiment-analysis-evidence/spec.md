# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图 `us-ss-batch-failure-isolation`（批量评分里单条失败不拖垮整批——提交 100 条文本时少数条失败只让那几条进 failed，其余仍出分并能单独重跑失败项）的验收证据契约：以 `scripts/sentiment-batch-isolation-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的真实批量打分与 MCP 工具面（`score_batch` / `retry_failed` / `get_task_status`，临时 SQLite、不触网、仅以 FakeLLM 替换模型客户端）；少量超长文本只进 `failed` 并各自带失败原因、其余正常文本照常出分且计数与实际一致，`retry_failed` 只重跑失败项、已 ok 项计入 `skipped_already_ok` 且原 ok 结果不被改写；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 批量评分失败隔离以真实批量打分输出为证据源
sentiment-analysis 蓝图的 `us-ss-batch-failure-isolation` SHALL 以 `scripts/sentiment-batch-isolation-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的 `score_batch` 输出为证据对象：临时 SQLite 落库、不触网、仅以 FakeLLM 替换模型客户端；少量超长文本 MUST 只进 `failed` 并各自带失败原因，其余正常文本 MUST 照常出分。

#### Scenario: 批量评分单条失败不拖垮整批且计数与实际一致
- **GIVEN** 一批含 3 条无标点单段超长文本（15000/18000/21000 字符）与 97 条正常文本的批量评分输入
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-failure-isolation --scenario acc-ss-isolation-1`
- **THEN** 退出 0 并输出 `pass us-ss-batch-failure-isolation.acc-ss-isolation-1`：返回 `total=100`、`ok=97`、`failed=3`、`skipped=0` 与 `task_id`；97 条正常文本逐条带 `score`/`band`/`confidence`/原文字面 `evidence_spans` 与 `as_of` 且 doc_id 恰为 `ok-000..ok-096`；3 条超长文本进 `failed`（doc_id 为 `long-1`/`long-2`/`long-3`），各自带不同失败原因（含「超长」与该条实际字符数）且不带分数记录；任务状态如实为 `failed`、`counts={pending:0,ok:97,failed:3}`；100 条均被尝试打分（模型调用 100 次，失败不短路）

### Requirement: retry_failed 只重跑失败项且不改写已 ok 结果
`sentiment-analysis` 蓝图 `us-ss-batch-failure-isolation` 的失败项重跑 SHALL 以真实 MCP 工具面（`retry_failed` / `get_task_status`）输出为证据对象；重跑 MUST 只覆盖 `failed`/`pending` 条目，已 `ok` 条目 MUST 计入 `skipped_already_ok` 且不重复打分，重跑后计数 MUST 更新、原 `ok` 结果 MUST NOT 被改写。

#### Scenario: retry_failed 只重跑失败项，已 ok 项计入 skipped_already_ok 且原结果不变
- **GIVEN** 上一步 100 条批量评分返回的 `task_id`（97 ok / 3 failed）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-failure-isolation --scenario acc-ss-isolation-2`
- **THEN** 退出 0 并输出 `pass us-ss-batch-failure-isolation.acc-ss-isolation-2`：经真实 MCP 工具面调用 `retry_failed` 返回 `task_id` 一致、`skipped_already_ok=97`、`remaining=[]`、`remaining_counts={failed:0,pending:0}`、`status=completed`；重跑结果仅 3 条失败项（`long-1`/`long-2`/`long-3`）且全部 `ok`（`total=3`、`ok=3`、`failed=0`），模型只被这 3 条调用（3 次，零重复打分）；`get_task_status` 更新为 `completed`、`progress=100/100`、`counts={pending:0,ok:100,failed:0}`，分数库共 100 条；原 97 条 ok 的分数记录与任务条目逐字段不变

### Requirement: us-ss-batch-failure-isolation 场景声明与蓝图双侧登记
`sentiment-analysis-batch-failure-isolation-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-batch-failure-isolation` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-ss-batch-failure-isolation 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-batch-failure-isolation-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-batch-failure-isolation.acc-ss-isolation-1`、`us-ss-batch-failure-isolation.acc-ss-isolation-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-batch-failure-isolation` 的 `links.changes` 含 `sentiment-analysis-batch-failure-isolation-evidence`，且 `status` 仍为 draft
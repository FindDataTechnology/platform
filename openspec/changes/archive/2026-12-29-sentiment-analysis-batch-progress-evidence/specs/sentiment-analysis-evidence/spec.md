# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图 `us-ss-batch-progress`（批量队列的进度可见——排队、进行、完成计数不是盲盒）的验收证据契约：以 `scripts/sentiment-batch-progress-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的批量队列与 `get_task_status` MCP 工具面（临时 SQLite、不触网、FakeLLM 仅替换模型客户端）；提交后轮询 MUST 返回 `processed`/`total`/`counts.failed` 计数且单调递增不回退，完成后再轮询只读且计数稳定不产生新评分；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 批量队列进度以真实 get_task_status 轮询输出为证据源
sentiment-analysis 蓝图的 `us-ss-batch-progress` SHALL 以 `scripts/sentiment-batch-progress-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的批量队列与 `get_task_status` MCP 工具面输出为证据对象：临时 SQLite 落库、不触网、仅以 FakeLLM 替身替换模型客户端；提交批次运行中轮询 MUST 返回 `processed`（已完成）/`total`（总数）/`counts.failed`（失败数）三个计数且 `pending+ok+failed==total`、`progress` 与 `processed/total` 一致，全程 `total` 不漂移、`processed`/`ok`/`failed` 单调递增不回退，且 MUST 观察到中间进度与运行中可见的失败数。

#### Scenario: 100 条提交后轮询进度返回三个计数且单调递增不回退
- **GIVEN** 一批 100 条文本（97 条正常 + 3 条超长文本）已提交，`score_batch` 已返回 `task_id`
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-progress --scenario acc-ss-prog-1`
- **THEN** 退出 0 并输出 `pass us-ss-batch-progress.acc-ss-prog-1`：后台线程经真实 MCP 工具面执行 `score_batch` 期间主线程持续轮询 `get_task_status`，每次返回含 `processed`/`total`/`counts.ok`/`counts.failed`/`progress` 且计数自洽（运行中允许 1 条提交边界差，终态严格相等）；`total` 恒为 100，`processed`/`ok`/`failed` 单调递增不回退，轮询观察到多个中间进度且 `failed` 运行中即可见；终态 `progress=100/100`、`ok=97`、`failed=3`，任务状态如实为 `failed`，提交返回的 `task_id` 与任务表一致

### Requirement: 完成后轮询只读且计数稳定
`sentiment-analysis` 蓝图的 `us-ss-batch-progress` 完成后再次轮询 SHALL 返回 `status=completed`、计数稳定且返回体一致；轮询 MUST NOT 触发模型调用、MUST NOT 新增评分记录或改写既有评分记录。

#### Scenario: 批次全部完成后再轮询：状态完成、计数稳定、不产生新评分
- **GIVEN** 一批 100 条正常文本已通过 `score_batch` 全部完成（`total=ok=100`、`skipped=0`、`failed=0`，`task_id` 已返回）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-progress --scenario acc-ss-prog-2`
- **THEN** 退出 0 并输出 `pass us-ss-batch-progress.acc-ss-prog-2`：连续 3 次经真实 MCP 工具面调用 `get_task_status` 均返回 `status=completed`、`processed=100`、`total=100`、`ok=100`、`failed=0`、`pending=0`、`progress=100/100` 且带 `finished_at`，3 次返回体逐字段一致；轮询前后 FakeLLM 调用次数保持 100 次、临时 SQLite 分数库记录保持 100 条且 `list_scores` 结果逐条不变——轮询本身零新增评分

### Requirement: us-ss-batch-progress 场景声明与蓝图双侧登记
`sentiment-analysis-batch-progress-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-batch-progress` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-ss-batch-progress 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-batch-progress-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-batch-progress.acc-ss-prog-1`、`us-ss-batch-progress.acc-ss-prog-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-batch-progress` 的 `links.changes` 含 `sentiment-analysis-batch-progress-evidence`，且 `status` 仍为 draft
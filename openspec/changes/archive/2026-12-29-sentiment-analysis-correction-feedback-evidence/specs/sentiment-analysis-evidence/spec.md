# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图 `us-ss-correction-feedback`（错分可提交纠错，进复核队列而不是直接改分——复核者希望把判错的条目连同理由提交为纠错样本，让纠错沉淀为口径改进的输入，历史评分不被静默改写）的验收证据契约：以 `scripts/sentiment-correction-feedback-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面（`score_document` / `submit_correction` / `list_corrections` / `review_correction` / `get_score`，临时 SQLite、不触网、FakeLLM 仅替换模型客户端）；提交错分纠错进待处理复核队列且原评分记录逐列不被改写，查看历史评分能带回关联纠错记录与处理状态（`pending` / `accepted` / `rejected`）；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，`market-annotations.json` 登记纠错队列工具注解，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 错分条目的纠错进入复核队列且原评分记录不被改写
sentiment-analysis 蓝图的 `us-ss-correction-feedback` SHALL 以 `scripts/sentiment-correction-feedback-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面（临时 SQLite、不触网、FakeLLM 仅替换模型客户端）为证据：复核者提交错分纠错（条目 id + 理由 + 期望口径）后进入待处理复核队列，原评分记录 MUST NOT 被改写或重打分。

#### Scenario: 提交错分纠错进复核队列且原评分记录逐列不变
- **GIVEN** 一条经真实 `score_document` 落库的评分（带 `id`、`score`/`band`/`confidence`、`evidence_spans`、`as_of`），直连临时 SQLite 取 `scores` 原始行作为基线
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-correction-feedback --scenario acc-ss-corr-1`
- **THEN** 退出 0 并输出 `pass us-ss-correction-feedback.acc-ss-corr-1`：`submit_correction(score_id, reason, expected_caliber)` 返回 `created=true`、`queue=corrections`、`status=pending`、`correction_id` 形如 `corr-*`、`score_id`/`doc_id` 绑定正确、理由与期望口径原样保存、`score_record_modified=false` 且 `original_score` 冻结原分/档位/逐字证据；`list_corrections(status=pending)` 能查到该队列项；不存在的 `score_id` 报 `not_found`、空理由报 `invalid_input` 且不落队列行；`scores` 原始行逐列不变、评分条数不变、模型调用保持 1 次

### Requirement: 查看历史评分可找到关联纠错记录与处理状态
sentiment-analysis 蓝图的 `us-ss-correction-feedback` SHALL 以真实 `list_corrections` / `review_correction` / `get_score` MCP 输出证明纠错队列与历史评分的关联：查看某条历史评分 MUST 能找到关联纠错记录及其处理状态（`pending` / `accepted` / `rejected`），处理纠错 MUST 只改纠错状态而不改原评分。

#### Scenario: 查看历史评分带回关联纠错记录与处理状态
- **GIVEN** 两条历史评分（`d1` 2 条纠错、`d2` 1 条纠错），其中 `d1` 的一条经 `review_correction` 置为 `accepted`、`d2` 的一条置为 `rejected`，`d1` 另一条保持 `pending`
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-correction-feedback --scenario acc-ss-corr-2`
- **THEN** 退出 0 并输出 `pass us-ss-correction-feedback.acc-ss-corr-2`：`review_correction` 只更新纠错状态、`resolution_note` 与 `resolved_at`；`list_corrections(status=pending)` 仅剩待处理项、按 `doc_id`/`score_id` 过滤能得到对应纠错；`get_score(doc_id=d1)` 原评分字段不变且 `correction_count=2`，关联纠错分别带 `accepted`（含处理备注）与 `pending` 状态、理由与期望口径；`get_score(doc_id=d2)` 带回 `rejected` 状态；`scores` 原始行逐列不变、评分条数不变、模型调用保持 2 次；不存在评分返回 `found=false`

### Requirement: us-ss-correction-feedback 场景声明与蓝图双侧登记
`sentiment-analysis-correction-feedback-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-correction-feedback` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；`market-annotations.json` MUST 登记 `submit_correction` / `list_corrections` / `review_correction` 工具注解与 `get_score` 关联纠错口径。

#### Scenario: us-ss-correction-feedback 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-correction-feedback-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-correction-feedback.acc-ss-corr-1`、`us-ss-correction-feedback.acc-ss-corr-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-correction-feedback` 的 `links.changes` 含 `sentiment-analysis-correction-feedback-evidence`，且 `status` 仍为 draft
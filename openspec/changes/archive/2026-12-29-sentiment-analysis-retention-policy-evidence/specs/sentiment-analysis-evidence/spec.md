# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图 `us-ss-retention-policy`（待评分文本的保留期有明文与默认值）的验收证据口径：以仓内可执行探针真跑兄弟仓 fd-sentiment 的真实 MCP 工具面、临时 SQLite 落盘与 /review 回查页渲染输出为证据源，覆盖两条蓝图验收场景与声明/蓝图双侧登记。

## ADDED Requirements

### Requirement: 文本保留策略可机读且两个提交入口接受 persist_text 并与策略一致
sentiment-analysis 蓝图的 `us-ss-retention-policy` SHALL 以 `scripts/sentiment-retention-policy-probe.py` 真跑兄弟仓 `fd-sentiment` 的 `get_retention_policy` / `score_document` / `score_batch` MCP 工具面（临时 SQLite、不触网、仅 FakeLLM 替身）为证据：策略 MUST 可机读返回默认 `persist_text=true`、默认保留期 365 天（自 `scored_at` 起算）、`persist_text=false` 不落库原文的语义、提交入口与回查面清单；两个提交入口 MUST 接受 `persist_text` 且记录标记（`text_stored`/`text_retention_days`/`text_expires_at`）与策略一致。

#### Scenario: 查看文本保留策略返回明确保留期与是否落库的机读说明
- **GIVEN** 任一提交入口（`score_document` 单篇提交与 `score_batch` 批量提交）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-retention-policy --scenario acc-ss-ret-1`
- **THEN** 退出 0 并输出 `pass us-ss-retention-policy.acc-ss-ret-1`：`get_retention_policy` 返回 `default_persist_text=true`、`default_retention_days=365`（正整数天数）、`retention_clock=scored_at`、`persist_text_parameter=persist_text`、`submission_entries` 覆盖 `score_document`/`score_batch`、`stored_behavior.text_stored=true`/`retention_days=365`、`not_stored_behavior.text_stored=false`/`retention_days=0`/`note` 含「原文」处置描述、`lookup_surfaces` 覆盖 `get_score`/`list_scores`/`get_score_batch`/`export_score_batch`/`get_task_status`/`/review`；默认 `score_document` 返回原文并标 `text_stored=true`/`text_retention_days=365`/`text_expires_at`，`persist_text=false` 仍返回 `score` 与 `evidence_spans` 且 `text=null`/`text_stored=false`/`text_retention_days=0`/`text_expires_at=null`；`score_batch` 行级 `persist_text=false` 与默认落库两条记录的标记分别与策略一致

### Requirement: 声明不落库的提交评分可返回且原文不出现在任何回查面
sentiment-analysis 蓝图的 `us-ss-retention-policy` SHALL 以真实 `score_document` / `score_batch` 提交结果、临时 SQLite 落盘与全部回查面输出为证据：声明 `persist_text=false` 的提交 MUST 照常返回评分结果与 `evidence_spans`，原文 MUST NOT 落进 `scores.text` 或 `task_items.result_json`，也 MUST NOT 出现在 `get_score` / `list_scores` / `list_score_batches` / `get_score_batch` / `get_task_status` / `export_score_batch`（json、csv） / `/review` 按批次浏览页等任何后续回查面；默认落库的对照记录 MUST 仍可完整取回原文。

#### Scenario: 不落库提交评分返回且所有回查面查不到原文
- **GIVEN** 一个声明 `persist_text=false` 的批量提交（行级与顶层开关，含默认落库对照）、一个声明 `persist_text=false` 的单篇提交与一个默认落库对照
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-retention-policy --scenario acc-ss-ret-2`
- **THEN** 退出 0 并输出 `pass us-ss-retention-policy.acc-ss-ret-2`：批量 3 条全部出分且返回 `batch_id` 与 `task_id`，不落库条目（`ns-1`/`ns-top`）的 `score` 与 `evidence_spans` 可返回且 `text=null`/`text_stored=false`，`score_batch` 返回体不含原文；单篇 `ns-single` 同样返回评分结果且 `text=null`/`text_stored=false`；直连临时 SQLite 断言 `scores` 中不落库记录 `text IS NULL`、`task_items.result_json` 不含原文；`get_score` / `list_scores`（按 `batch_id` 与全量） / `list_score_batches` / `get_score_batch` / `get_task_status` / `export_score_batch`（json 与 csv） / `/review` 的 `render_batch_detail` 页面全部查不到不落库原文，默认落库对照 `st-1` 仍可取回全文

### Requirement: us-ss-retention-policy 场景声明与蓝图双侧登记
`sentiment-analysis-retention-policy-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-retention-policy` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；`market-annotations.json` 与两份 `domains.json` 的 sentiment 能力描述 MUST 登记文本保留策略（保留期 / `persist_text=false` 不落库原文）口径。

#### Scenario: us-ss-retention-policy 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-retention-policy-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-retention-policy.acc-ss-ret-1`、`us-ss-retention-policy.acc-ss-ret-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-retention-policy` 的 `links.changes` 含 `sentiment-analysis-retention-policy-evidence`，且 `status` 仍为 draft
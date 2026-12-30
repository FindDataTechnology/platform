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

### Requirement: 在线撤回评分保留原始分与撤回理由两条历史且原评分记录不被改写
sentiment-analysis 蓝图的 `us-ss-economy-online-revoke` SHALL 以 `scripts/sentiment-revoke-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面（`score_document` / `revoke_score` / `list_scores`，临时 SQLite、不触网、FakeLLM 仅替换模型客户端）为证据：复核者以 `doc_id` 附理由撤回一条已落库评分后，记录 MUST 进入撤回态并保留原始分与撤回理由两条历史，原 `scores` 行 MUST NOT 被改写，`list_scores` MUST 默认隐藏撤回记录并在 `include_revoked=true` 时可回查。

#### Scenario: 按 doc_id 附理由撤回后进入撤回态且 list_scores 默认隐藏
- **GIVEN** 一条经真实 `score_document` 落库的评分记录（带 `id`、`score`/`band`/`confidence`、`evidence_spans`、`as_of`），直连临时 SQLite 取 `scores` 原始行作为基线
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-economy-online-revoke --scenario acc-ss-revoke-1`
- **THEN** 退出 0 并输出 `pass us-ss-economy-online-revoke.acc-ss-revoke-1`：`revoke_score(doc_id, reason, reviewer)` 返回 `revoked=true`、`status=revoked`、`created=true`、`revocation_id` 形如 `rev-*`、`revoked_at` 非空、`score_record_modified=false`，`original_score` 冻结原分/档位/置信度/逐字证据/`as_of`，`history` 两条为 `["score","revocation"]`（原始分快照 + 带理由与撤回时间的撤回记录）；`scores` 原始行逐列不变、评分条数不变、`score_revocations` 仅追加 1 条并保留理由/复核者/`original_json` 快照；`list_scores(doc_id)` 与全量默认查询 count/total 均为 0，`include_revoked=true` 回查到 1 条且带撤回态/时间/理由/标识与原始 `evidence_spans`/`as_of`；重复撤回幂等且不再新增行；全程模型调用保持 1 次

### Requirement: 已撤回记录按 doc_id 取回明示撤销态且不把旧分当现行分
sentiment-analysis 蓝图的 `us-ss-economy-online-revoke` SHALL 以真实 `get_score` / `list_scores` MCP 输出证明已撤回记录的取回语义：下游再次按 `doc_id` 取回 MUST 明示撤销态与撤回时间，MUST NOT 回退成 `found=false`，也 MUST NOT 把旧分当作现行分返回。

#### Scenario: 已撤回记录再次取回明示撤销态与撤回时间
- **GIVEN** 临时 SQLite 中两条评分：`rev-doc-2` 已被 `revoke_score` 撤回，`active-doc-2` 保持现行
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-economy-online-revoke --scenario acc-ss-revoke-2`
- **THEN** 退出 0 并输出 `pass us-ss-economy-online-revoke.acc-ss-revoke-2`：`get_score(doc_id=rev-doc-2)` 返回 `found=true`、`status=revoked`、`revoked=true`、`score_withdrawn=true`、`revoked_at` 与撤回返回一致、`revocation_reason`/`reason`/`revocation_id` 保留；顶层无 `score`/`band`/`confidence` 且 `current_score=null`，旧分只在 `original_score`（含原 `evidence_spans` 与 `as_of`）与 `history` 两条记录中可回查；再次取回结果一致；未撤回的 `active-doc-2` 仍返回现行分（`revoked=false`、`status=active`）；真不存在的 `doc_id` 仍返回 `found=false`；`list_scores` 默认只剩现行记录、`include_revoked=true` 可回查两条；撤回与回查不调用模型（模型调用保持 2 次）

### Requirement: 场景声明与蓝图双侧登记
`sentiment-analysis-online-revoke-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-economy-online-revoke` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；`market-annotations.json` MUST 登记 `revoke_score` 注解并声明 `list_scores` 的 `include_revoked` 与 `get_score` 的撤销态/撤回时间/不把旧分当现行分口径。

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-online-revoke-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-economy-online-revoke.acc-ss-revoke-1`、`us-ss-economy-online-revoke.acc-ss-revoke-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-economy-online-revoke` 的 `links.changes` 含 `sentiment-analysis-online-revoke-evidence`，且 `status` 仍为 draft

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

### Requirement: 口径漂移告警以真实声明与实际记录的差异为证据源
sentiment-analysis 蓝图的 `us-ss-calibration-drift-alert` SHALL 以 `scripts/sentiment-calibration-drift-probe.py`（经 `scripts/test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面输出为证据对象：临时 SQLite 落库、不触网、仅以 FakeLLM 替身替换模型客户端；声明口径与实际记录不一致时 `current_prompt_version` MUST 返回 `declared_matches_actual=false` 并列出差异明细，`check_drift_alerts` MUST 落一条带差异明细的 `prompt_drift` 告警事件且可回查、重复扫描幂等，声明与记录一致时 MUST 返回 `declared_matches_actual=true`。

#### Scenario: 声明 v7 与 v6 实际记录不一致时触发带差异明细的 prompt_drift 告警
- **GIVEN** 服务声明 `prompt_version=v7`、`model=deepseek-v4.1-flash`，临时 SQLite 中已有 2 条由 v6 真实打分入口产出的记录（`legacy-01`、`legacy-02`）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-calibration-drift-alert --scenario acc-ss-drift-1`
- **THEN** 退出 0 并输出 `pass us-ss-calibration-drift-alert.acc-ss-drift-1`：v6 时期对照 `current_prompt_version` 返回 `declared_matches_actual=true` 且 `mismatches=[]`；切到声明 v7/model=deepseek-v4.1-flash 后 `current_prompt_version` 返回 `declared_matches_actual=false`、`mismatches` 恰 1 条（`field=prompt_version`、`declared=v7`、`actual=v6`、`records=2`、`sample_doc_ids={legacy-01,legacy-02}`）；`check_drift_alerts` 落 1 条 `prompt_drift` 告警事件（`differences` 含字段/声明值/实际值/条数，原文含 `prompt_version`、`v7`、`v6`、`2 条记录` 与样例 `doc_id`，`alert_id` 在 `recorded_alert_ids` 中）；`list_drift_alerts(kind=prompt_drift)` 按 `alert_id` 与 `differences` 原样回查 1 条；重复扫描 `newly_recorded_alert_ids=[]` 且事件数保持 1

### Requirement: 置信度漂移告警以真实窗口记录与显式阈值为证据源
sentiment-analysis 蓝图的 `us-ss-calibration-drift-alert` SHALL 以真实 `score_batch` 落库的同口径评分记录与 `check_drift_alerts` / `list_drift_alerts` 输出为证据：同一口径（`prompt_version + model`）最近 7 日窗口有 ≥30 条可统计样本且前一等长窗口可对比时，高置信档（`confidence ≥ 0.8`）占比相对前一窗口下降达到或超过告警阈值 MUST 触发 `confidence_drift` 告警，告警 MUST 带两个窗口的起止时间、前后分布对比与本次使用的阈值数字（阈值随告警原文打印、显式生效、不设隐含默认）。

#### Scenario: 同一口径两窗真实记录高置信占比骤降触发带窗口/分布/阈值数字的告警
- **GIVEN** 同一口径 `v7`/`deepseek-v4.1-flash` 的 60 条真实 `score_batch` 记录（`as_of` 归窗：前窗 `2026-12-15..2026-12-21` 30 条中 24 条高置信，本窗 `2026-12-22..2026-12-28` 30 条中 6 条高置信）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-calibration-drift-alert --scenario acc-ss-drift-2`
- **THEN** 退出 0 并输出 `pass us-ss-calibration-drift-alert.acc-ss-drift-2`：`list_scores` 时间窗独立回读两窗各 30 条、高置信条数 24/6 与记录 `model` 一致；默认阈值（`window_days=7`、`min_samples=30`、`high_confidence_threshold=0.8`、`drop_threshold=0.2`、`window_basis=as_of`）下 `check_drift_alerts` 落 1 条 `confidence_drift` 告警：口径为 `v7`/`deepseek-v4.1-flash`，两窗 `start`/`end`/`samples`/`high_confidence_count`/`high_confidence_share`（0.8→0.2）与 `confidence_histogram`/`bands` 分布齐全，降幅 0.6（60.00 个百分点），`threshold` 字段回显本次阈值；告警原文同时打印两窗起止、`0.8000`/`0.2000`、`下降 0.6000`、`60.00 个百分点`、`阈值 0.20`、`本次生效阈值`、`前后分布对比`、`confidence ≥ 0.80`、`最小样本 30`；事件落库可回查且重复扫描不重复记；显式传 `drop_threshold=0.7` 不触发（`status=below_threshold`、回显阈值 0.7），传 `0.6`（等于降幅）触发且原文打印 `阈值 0.60（60.00 个百分点，本次生效阈值）`

### Requirement: us-ss-calibration-drift-alert 场景声明与蓝图双侧登记
`sentiment-analysis-calibration-drift-alert-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-calibration-drift-alert` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

#### Scenario: us-ss-calibration-drift-alert 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-calibration-drift-alert-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-calibration-drift-alert.acc-ss-drift-1`、`us-ss-calibration-drift-alert.acc-ss-drift-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-calibration-drift-alert` 的 `links.changes` 含 `sentiment-analysis-calibration-drift-alert-evidence`，且 `status` 仍为 draft

### Requirement: 语言覆盖逐条标注以真实 score_batch / score_document 输出为证据源
sentiment-analysis 蓝图的 `us-ss-language-coverage` SHALL 以 `scripts/sentiment-language-probe.py` 真跑兄弟仓 `fd-sentiment` 的 `score_batch` / `score_document` / `list_scores` MCP 工具面（临时 SQLite、不触网、仅 FakeLLM 替身）为证据：中英混排批次 MUST 逐条标注 `language`、`language_coverage` 与 `language_detail`（含 `zh_ratio`、`mixed_quality`），不覆盖条目 MUST 以 `status=not_covered`、`score=null` 明示而非 0 分且不调模型、不落库；混排低质 MUST 明示 `mixed_quality=low`；单篇不覆盖语言 MUST 显式拒绝并给出支持范围。

#### Scenario: 中英混排批次逐条标注语言判定与覆盖状态且不覆盖条目给明确标记而非 0 分
- **GIVEN** 一批 4 条中英混排评论：`zh-1`（纯中文）、`mix-ok`（中文主导混排，`zh_ratio >= 口径声明的 mixed_zh_min_ratio`）、`mix-low`（英文主导混排、混排低质）、`en-1`（全英文）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-language-coverage --scenario acc-ss-lang-1`
- **THEN** 退出 0 并输出 `pass us-ss-language-coverage.acc-ss-lang-1`：`score_batch` 返回 `rejected=false`、`total=4`、`ok=2`、`not_covered=2`、`failed=0`、`skipped=0` 与含 `prompt_version`/`mixed_zh_min_ratio`/`supported_range`（含 zh）的 `language_coverage` 声明；`results` 4 条均带 `language`/`language_coverage`/`language_detail`，其中 `zh-1`=`ok/zh/covered` 正常出分、`mix-ok`=`ok/mixed/partial`（`mixed_quality=ok`，`zh_ratio >= mixed_zh_min_ratio`）正常出分，两条 `record` 与 `list_scores` 落库记录均带语言标注；`mix-low`（`language=mixed`、`mixed_quality=low`、`zh_ratio < mixed_zh_min_ratio`）与 `en-1`（`language=en`）均为 `status=not_covered`、`language_coverage=not_covered`、`score=null`（不是 0 分）、`record=null`、`error` 含 `not_covered` 与 zh 支持范围；模型只对覆盖的 `zh-1`/`mix-ok` 调用，不覆盖两条不落库；`score_document` 对混排低质单篇返回 `error=language_not_covered`、`language=mixed`、`language_coverage=not_covered`、`mixed_quality=low`、`score=null`、含 zh 的 `supported_range` 且不调模型

### Requirement: 全英文批次的口径覆盖声明与实际一致
sentiment-analysis 蓝图的 `us-ss-language-coverage` SHALL 以 `current_prompt_version` 的 `language_coverage` 声明与实际 `score_batch` 行为一致为证据：声明 MUST 含 `by_language`、`supported_range` 与 `unsupported_range`，读取 MUST NOT 调用模型；全英文批次在声明不覆盖英文时 MUST 批次级明示拒绝（`rejected=true`、`error=language_not_covered`）并说明支持范围，逐条标注 `not_covered`、`score=null`、零模型调用、零落库。

#### Scenario: 全英文批次按口径覆盖声明批次级明示拒绝并说明支持范围
- **GIVEN** 经 `current_prompt_version` 读到的口径覆盖声明（`by_language.zh=covered`、`by_language.en=not_covered`、`supported_range` 含 zh、`unsupported_range` 含 en），以及一批 2 条全英文评论（`en-1`、`en-2`）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-language-coverage --scenario acc-ss-lang-2`
- **THEN** 退出 0 并输出 `pass us-ss-language-coverage.acc-ss-lang-2`：`current_prompt_version` 返回的 `language_coverage` 声明 `prompt_version` 与当前版本一致且不调模型；`score_batch` 返回的 `language_coverage` 与声明一致；实际 `rejected=true`、`error=language_not_covered`、`total=2`、`ok=0`、`not_covered=2`、`failed=0`、`skipped=0`、`supported_range` 与声明一致、`reason` 含「支持范围」与 zh；2 条结果均为 `language=en`、`language_coverage=not_covered`、`status=not_covered`、`score=null`（非 0 分）、`error` 含 `not_covered` 与 zh；模型零调用、`list_scores` 零落库

### Requirement: us-ss-language-coverage 场景声明与蓝图双侧登记
`sentiment-analysis-language-coverage-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-language-coverage` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；`market-annotations.json` MUST 声明 `language_coverage`、`mixed_quality`、`score=null (never 0)`、`language_not_covered`、`supported_range` 与全英文批次级拒绝口径。

#### Scenario: us-ss-language-coverage 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-language-coverage-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-language-coverage.acc-ss-lang-1`、`us-ss-language-coverage.acc-ss-lang-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-language-coverage` 的 `links.changes` 含 `sentiment-analysis-language-coverage-evidence`，且 `status` 仍为 draft

### Requirement: 历史评分按批次分组、可翻页且可用一个 batch_id 整批取回
sentiment-analysis 蓝图的 `us-ss-batch-review` SHALL 以 `scripts/sentiment-batch-review-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面与 `/review` 回查页（临时 SQLite、不触网、FakeLLM 仅替换模型客户端）为证据：评分记录落 `batch_id`，批次列表按批次分组分页、未分批单列，每个批次可用一个 `batch_id` 整批取回成员且 `/review` 页可翻页整批查看。

#### Scenario: 两个批次加一条未分批记录：批次列表分页、batch_id 整批取回、/review 页可翻页
- **GIVEN** 经真实 `score_batch` 建两个显式 batch_id 的批次（`review-batch-a` 2 条、`review-batch-b` 3 条，as_of 跨日/跨月）并经 `score_document` 建 1 条未分批记录
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-review --scenario acc-ss-review-1`
- **THEN** 退出 0 并输出 `pass us-ss-batch-review.acc-ss-review-1`：`list_score_batches(limit/offset)` 返回 `total=2`、`unbatched_count=1`、最新批次在前，`limit=1` 两页覆盖两个不同批次且 `has_more` 正确；`get_score_batch(batch_id=...)` 与 `list_scores(batch_id=...)` 整批取回成员且每条带 `as_of` 与逐字 `evidence_spans`，不存在批次 `found=false` 不返回成员；真实 ASGI 应用 `GET /review?page=1&per_page=1` / `page=2` 按批次分组分页（`data-total="2"`、`data-total-pages="2"`、next/prev 链接、未分批单列），沿 `batch-open` 链接取到该批全部 3 条成员，批次成员 2 条/页两页合计等于整批 3 条，不存在批次 404 明示缺失

### Requirement: list_scores 按 doc_id、prompt_version、since/until 回查且时间窗不冒充按批次回查
sentiment-analysis 蓝图的 `us-ss-batch-review` SHALL 以真实 `list_scores` 输出证明筛选维度：`doc_id`/`prompt_version`/`since`/`until` 过滤返回 `count` 与 `items`，每条带 `as_of` 与逐字 `evidence_spans`；`market-annotations.json` MUST 登记批次工具并声明时间窗筛选是独立维度。

#### Scenario: 按 doc_id、prompt_version、since/until 回查返回 count 与 items 且每条带 as_of 与 evidence_spans
- **GIVEN** 两个批次的 5 条记录与 1 条未分批记录（as_of 分别为 2026-12-01、2026-11-20、2026-12-15×2、2026-12-28、2026-12-10）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-batch-review --scenario acc-ss-review-2`
- **THEN** 退出 0 并输出 `pass us-ss-batch-review.acc-ss-review-2`：`list_scores` 按 `doc_id`、`prompt_version`、`since/until` 过滤均返回 `count` 与 `items`，每条带 `as_of` 与逐字 `evidence_spans`（`quote` 等于原文切片且带 `char_start`/`char_end`），不存在的 `doc_id`/`prompt_version` 返回 0 条空集合；时间窗结果跨 2 个批次且混入未分批记录、顶层无批次分组字段，12-15 窗口只截到批次 B 的 2/3 条、12-01 窗口只截到批次 A 的 1/2 条，而同 `batch_id` 的 `get_score_batch` 整批取回 2/3 条，`batch_id × 时间窗` 取交集得到 2 条——时间窗筛选与批次回查是两个独立维度；零模型调用

### Requirement: us-ss-batch-review 场景声明与蓝图双侧登记
`sentiment-analysis-batch-review-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-batch-review` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；`market-annotations.json` 与两份 `domains.json` 的 sentiment 能力描述 MUST 登记批次标识与 `/review` 按批次浏览口径。

#### Scenario: us-ss-batch-review 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-batch-review-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-batch-review.acc-ss-review-1`、`us-ss-batch-review.acc-ss-review-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-batch-review` 的 `links.changes` 含 `sentiment-analysis-batch-review-evidence`，且 `status` 仍为 draft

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

### Requirement: 金标评测按置信度分桶给出命中率与准确率且校准失效显式标出
sentiment-analysis 蓝图的 `us-ss-gold-eval` SHALL 以 `scripts/sentiment-gold-eval-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面（`run_evaluation` / `compare_evaluations`，临时 SQLite、不触网、FakeLLM 仅替换模型客户端）为证据：用某个 `set_version` 跑一次金标评测 MUST 返回 `run_id`、`prompt_version`、`set_version` 与按置信度分桶的命中率/准确率，高置信桶不达标时 MUST 显式标出校准失败；运行回执 MUST 落库可回读。

#### Scenario: 用某个 set_version 跑金标评测且高置信桶不达标时显式标出校准失败
- **GIVEN** 临时 SQLite 中经真实 `Store.upsert_gold` 写入 6 条金标（`e0..e2` 期望 `bearish`，`e3..e5` 期望 `strong_bullish`），FakeLLM 对 `e0..e2` 返回 `confidence=0.95` 的 `strong_bullish`（高置信桶全错）、对 `e3..e5` 返回 `confidence=0.55` 的 `strong_bullish`（低置信桶全对）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-gold-eval --scenario acc-ss-eval-1`
- **THEN** 退出 0 并输出 `pass us-ss-gold-eval.acc-ss-eval-1`：`run_evaluation(set_version, prompt_version="v7")` 返回以 `eval-` 开头的 `run_id`、`prompt_version=v7`、一致的 `set_version` 与 `model`、`samples_scored=6`、`hits=3`、`hit_rate=0.5`；`calibration.ok=false`、`calibration.shape=monotonic_decreasing`、`calibration.note` 含「校准失败」；分桶表含 `0.50-0.70`（3 条全对，`accuracy=hit_rate=1.0`）与 `0.85-1.00`（3 条全错，`accuracy=hit_rate=0.0`）；模型调用 6 次；直连 SQLite 核对 `eval_runs` 原始行 `prompt_version/set_version/samples=6/hits=3/hit_rate=0.5/calibration_ok=false`；`compare_evaluations([run_id])` 只读回读该回执（`calibration_ok=false`、`samples=6`、`hit_rate=0.5`、`concurrency=1`）且不触发模型调用

### Requirement: 多次评测运行并排对比且零样本运行如实列出
sentiment-analysis 蓝图的 `us-ss-gold-eval` SHALL 以真实 `compare_evaluations` MCP 输出证明多次评测运行可并排对比：按 `prompt_version`、`model`、`set_version`、`samples`、`hit_rate`、`calibration_ok` 并排返回，零样本运行 MUST 列出而不是隐藏，且 MUST NOT 被标为校准通过。

#### Scenario: 并排对比多次评测运行并标出零样本运行
- **GIVEN** 临时 SQLite 中 4 条金标与 3 次真实 `run_evaluation` 运行：run1 `v7/fake-model-a/concurrency=1`（低置信桶全错、高置信桶全对，`samples=4, hit_rate=0.5, calibration.ok=true`）；run2 `v6/fake-model-b/concurrency=2`（全对，`samples=4, hit_rate=1.0, calibration.ok=true`）；run3 `v5/fake-model-c/concurrency=1`（全部样本网关 503 失败，零样本：`samples_scored=0, hit_rate=null, status=no_samples, calibration.ok=false`）
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-gold-eval --scenario acc-ss-eval-2`
- **THEN** 退出 0 并输出 `pass us-ss-gold-eval.acc-ss-eval-2`：直连 SQLite 核对 `eval_runs` 共 3 行且零样本行 `samples=0/hit_rate=null/calibration_ok=false`；`compare_evaluations([run1, run2, run3])` 按序返回 3 行：run1/run2 的 `prompt_version/model/set_version/samples/hit_rate/calibration_ok/concurrency/status=ok` 逐项一致；run3 零样本运行被列出而不隐藏（`prompt_version=v5`、`model=fake-model-c`、`set_version` 一致、`samples=0`、`hit_rate=null`、`calibration_ok=false`、`status=no_samples`、`note` 含「无有效样本」）；对比只读不触发模型调用

### Requirement: us-ss-gold-eval 场景声明与蓝图双侧登记
`sentiment-analysis-gold-eval-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-gold-eval` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；`market-annotations.json` MUST 登记 `run_evaluation` / `compare_evaluations` 注解，`market-catalog.json` 的 `fd-sentiment` 描述 MUST 声明含置信度校准。

#### Scenario: us-ss-gold-eval 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-gold-eval-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-gold-eval.acc-ss-eval-1`、`us-ss-gold-eval.acc-ss-eval-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-gold-eval` 的 `links.changes` 含 `sentiment-analysis-gold-eval-evidence`，且 `status` 仍为 draft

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

### Requirement: 首跑者三步 quickstart 以 domains.json 指引与真实三步输出为证据源
sentiment-analysis 蓝图的 `us-ss-quickstart-guide` SHALL 以 `scripts/sentiment-quickstart-probe.py`（经 `test-sentiment-analysis-stories.mjs` 调用）真跑兄弟仓 `fd-sentiment` 的 `run_quickstart` 为证据（临时 SQLite、不触网、FakeLLM 仅替换模型客户端）。两份 `domains.json` 的 `serious-social.quickstart_guide` MUST 一致且含三步、与 `QUICKSTART_CORPUS` 同源的语料、凭据/通道预检项；pack 名 MUST 与 `docs/fleet-templates/staging/teams/intel-sentiment.json` 团队模板一致，`review_url_template` MUST 为 `/review?doc_id={doc_id}`；不要求回改已同步在架 pack 的 `serious-social.backing`。

#### Scenario: 全新环境按 domains.json 三步指引走完拿到带 evidence_spans 的评分且页面按 doc_id 回查
- **GIVEN** 全新临时 SQLite 环境与 FakeLLM 替身（按 `doc_id` 返回语料逐字引文与正确 `char_start`/`char_end`），两份 `domains.json` 的 `serious-social.quickstart_guide` 与 `fd-sentiment` 语料同源
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-quickstart-guide --scenario acc-ss-quick-1`
- **THEN** 退出 0 并输出 `pass us-ss-quickstart-guide.acc-ss-quick-1`：第 1 步装上「情报舆情团队」pack 且凭据/通道预检通过；第 2 步 `score_batch` 三条 quickstart 语料全部出分且每条记录带非空逐字 `evidence_spans`（`quote` 等于原文 `char_start:char_end` 切片、`batch_id=quickstart`），直连 SQLite 核对 `scores` 原始行 `evidence_json` 与记录一致、共 3 条，模型调用 3 次；第 3 步回查 `doc_id=qs-comment-1`，真实 ASGI 应用 `GET /review?doc_id=qs-comment-1` 返回 200 并渲染 `data-testid="doc-summary"`、`data-doc-id="qs-comment-1"`、`data-testid="evidence-span"` 与逐字引文，未知 `doc_id` 返回 404 且含 `data-testid="doc-missing"`

### Requirement: 缺凭据或通道未开在第一步明确报缺且不调模型不落分数
sentiment-analysis 蓝图的 `us-ss-quickstart-guide` SHALL 以真实 `run_quickstart` / `preflight` 输出证明第一步预检：缺凭据、通道未开、通道禁用或未装「情报舆情团队」pack 时 MUST 停在 `stopped_at_step=1`、`error=quickstart_preflight_failed`，在 `message`/`missing` 点名缺什么，且 MUST NOT 进入第二步、调用模型或落评分记录。

#### Scenario: 缺凭据或通道未开或未装 pack 都在第一步报缺且零模型调用零落库
- **GIVEN** 四类第一步受阻输入（缺凭据 `api_key=""`；通道未开 `base_url=""`/`model=""`；通道显式禁用 `channel_enabled=false`；未装 pack `pack_installed=false`）以及清空凭据/通道环境变量后的缺省环境
- **WHEN** 运行 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-quickstart-guide --scenario acc-ss-quick-2`
- **THEN** 退出 0 并输出 `pass us-ss-quickstart-guide.acc-ss-quick-2`：四类受阻输入均返回 `ok=false`、`stopped_at_step=1`、`error=quickstart_preflight_failed`、`steps` 长度 1；`message` 分别点名 `FD_SENTIMENT_LLM_API_KEY`（缺凭据）、`FD_SENTIMENT_LLM_BASE_URL` 与 `FD_SENTIMENT_MODEL`（通道未开）、`FD_SENTIMENT_CHANNEL_ENABLED`（显式禁用）、`情报舆情团队`（未装 pack），`missing` 带对应 `kind`/`env`；`NeverLLM` 零调用、`list_scores` 为空且 `scores` 原始表 0 行、pack 安装回调未被调用；缺省环境 `preflight()` 同样在 `step=1` 同时点名「缺凭据」与「通道未开」及对应环境变量，且预检项与 `domains.json` 声明的凭据/通道环境变量清单一致

### Requirement: us-ss-quickstart-guide 场景声明与蓝图双侧登记
`sentiment-analysis-quickstart-guide-evidence` SHALL 在 `acceptance.yaml` 声明 `us-ss-quickstart-guide` 的 2 条 dotted 场景并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；两份 `domains.json` 的 `serious-social.quickstart_guide` MUST 含 3 步、语料、预检项与回查页模板。

#### Scenario: us-ss-quickstart-guide 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs sentiment-analysis-quickstart-guide-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-ss-quickstart-guide.acc-ss-quick-1`、`us-ss-quickstart-guide.acc-ss-quick-2`）valid；`product-blueprints/sentiment-analysis.yaml` 的 `us-ss-quickstart-guide` 的 `links.changes` 含 `sentiment-analysis-quickstart-guide-evidence`，且 `status` 仍为 draft

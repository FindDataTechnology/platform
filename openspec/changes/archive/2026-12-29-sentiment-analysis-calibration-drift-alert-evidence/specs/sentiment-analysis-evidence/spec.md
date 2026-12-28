# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图的 `us-ss-calibration-drift-alert`（口径漂移与置信度漂移的告警：线上实际使用的 `prompt_version`/`model` 与声明不一致，或同一口径下的置信度分布在滑动窗口内显著偏移时，收到一条告警，避免口径漂移悄悄改变下游看到的分数）的场景证据契约：以 `scripts/sentiment-calibration-drift-probe.py` 真跑兄弟仓 `fd-sentiment` 的真实 MCP 工具面（`current_prompt_version` / `score_batch` / `list_scores` / `check_drift_alerts` / `list_drift_alerts`，临时 SQLite、不触网）为证据，约束声明口径与实际记录不一致时 `declared_matches_actual=false` 并落带差异明细的 `prompt_drift` 告警事件；同一口径 7 日窗口 ≥30 样本时高置信（`confidence ≥ 0.8`）占比下降达到或超过阈值落 `confidence_drift` 告警，且告警原文打印两个窗口起止、前后分布对比与本次使用的阈值数字（阈值显式生效、不设隐含默认）；并由 `acceptance.yaml` 场景声明与蓝图 `links.changes` 双侧登记；故事 `status` 保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定。

## ADDED Requirements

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
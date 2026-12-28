# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图 `us-ss-language-coverage`（中英混排文本的评分口径有明示）的验收证据口径：以仓内可执行探针真跑兄弟仓 fd-sentiment 的 MCP 工具面与临时 SQLite 实际输出为证据源，覆盖两条蓝图验收场景与声明/蓝图双侧登记。

## ADDED Requirements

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
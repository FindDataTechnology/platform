# sentiment-analysis-evidence Specification

## Purpose

sentiment-analysis 蓝图的 us-ss-gold-eval（金标评测与置信度校准：用金标集跑评测、按置信度分桶看命中率并跨评测运行对比模型/版本/样本量，高分桶表现变差时机器标出校准失效，当前 status: draft）在蓝图里没有 links.changes、没有承载它的 change 与 acceptance.yaml，实时缺口扫描持续把它列为 story gap（acceptance 2 条：acc-ss-eval-1、acc-ss-eval-2）。上一轮工作包（pkt-153）提交的探针与场景映射未真正落地 main，本包基于当前 main 重新完成，且不再沿用未落地旧改动。

## ADDED Requirements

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
---
lane: fix
stories:
  - us-ss-gold-eval
---

# Change: sentiment-analysis-gold-eval-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-gold-eval`（金标评测与置信度校准：用金标集跑评测、按置信度分桶看命中率并跨评测运行对比模型/版本/样本量，高分桶表现变差时机器标出校准失效，当前 `status: draft`）在蓝图里没有 `links.changes`、没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描持续把它列为 story gap（acceptance 2 条：`acc-ss-eval-1`、`acc-ss-eval-2`）。上一轮工作包（pkt-153）提交的探针与场景映射未真正落地 main，本包基于当前 main 重新完成，且不再沿用未落地旧改动。

金标评测的实现本体已在兄弟仓 `fd-sentiment` 落地：`fd_sentiment/evaluate.py` 的 `run_eval` 对金标集逐条走真实打分链路（`score_document`、evidence_spans 校验、幂等键与落库），按置信度桶 `0.0-0.5 / 0.5-0.7 / 0.7-0.85 / 0.85-1.00` 给出每桶 `samples / hits / hit_rate / accuracy`，桶样本 ≥3 才参与校准判定，整体形态单调递减或端点高置信不如低置信时 `calibration.ok=false` 且在 `calibration.note` 显式标出「校准失败」；全部样本失败时 `status=no_samples`、`hit_rate=null`、`calibration.ok=false`，不冒充 0% 命中或校准通过；每次运行以 `eval-<12位hex>` 的 `run_id` 写入 `eval_runs`（prompt_version / model / set_version / samples / hits / hit_rate / calibration_ok / report）。`compare_runs` 按 `run_ids` 并排返回 `prompt_version / model / set_version / samples / hit_rate / calibration_ok / calibration_note / concurrency / status`，零样本运行一并列出并重判为 `status=no_samples`、`hit_rate=null`、`calibration_ok=false` 附「无有效样本」说明，不隐藏失败轮次。MCP 工具面 `run_evaluation` / `compare_evaluations` 已在 `fd_sentiment/server.py` 暴露，`market-annotations.json` 已登记两条工具注解，`market-catalog.json` 的 `fd-sentiment` 描述已声明「金标评测含置信度校准」。

本 change 补齐本仓侧的收口证据载体与双侧登记：新增真跑探针 `scripts/sentiment-gold-eval-probe.py` 并在 `scripts/test-sentiment-analysis-stories.mjs` 注册两条场景检查，新增 `acceptance.yaml` 声明 2 条 `command-succeeds` 场景、规格增量与提案/任务记录，并在 `product-blueprints/sentiment-analysis.yaml` 为故事登记 `links.changes: [sentiment-analysis-gold-eval-evidence]`（version 13→14）；不重复实现评测能力、不改动兄弟仓、不把故事 `status` 手改成 verified。

## Stories

- `us-ss-gold-eval` — 金标评测与置信度校准（r-eval）。

## What Changes

1. 新增 `scripts/sentiment-gold-eval-probe.py`：真跑兄弟仓 `fd-sentiment` 的 `run_evaluation` / `compare_evaluations` 真实 MCP 工具面（fastmcp Client + `build_server()`，临时 SQLite、不触网，FakeLLM 仅替换模型客户端）；金标集经真实 `Store.upsert_gold` 写入，评测走真实打分链路，回执直连 SQLite 核对 `eval_runs` 原始行。
2. 修改 `scripts/test-sentiment-analysis-stories.mjs`：新增 `goldEvalProbe(scenario)` 调用封装（复用 `sentimentRepo` / `sentimentPython` 定位兄弟仓与运行环境）并注册 `us-ss-gold-eval.acc-ss-eval-1` / `acc-ss-eval-2` 两条场景检查：先校验 `market-annotations.json` 注解与 `market-catalog.json` 描述含校准声明，再真跑对应探针场景。
3. 新增 `openspec/changes/sentiment-analysis-gold-eval-evidence/acceptance.yaml`：2 条 `command-succeeds` 场景声明，`target` 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-gold-eval --scenario <id>`，`expect: "pass"`。
4. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-gold-eval` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
5. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-gold-eval` 登记 `links.changes: [sentiment-analysis-gold-eval-evidence]`，version 13→14 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
6. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-ss-eval-1`（用某个 `set_version` 跑一次金标评测 → 返回 `run_id`、`prompt_version`、`set_version` 与分桶命中率，校准失效时显式标出）：探针经真实 `Store.upsert_gold` 写入 6 条金标（`e0..e2` 期望 `bearish`，`e3..e5` 期望 `strong_bullish`），FakeLLM 对 `e0..e2` 返回 `confidence=0.95` 的 `strong_bullish`（高置信桶全错）、对 `e3..e5` 返回 `confidence=0.55` 的 `strong_bullish`（低置信桶全对），调用 `run_evaluation(set_version, prompt_version="v7")`：断言返回 `run_id` 以 `eval-` 开头、`prompt_version=v7`、`set_version` 一致、`model` 一致、`samples_scored=6`、`hits=3`、`hit_rate=0.5`；`calibration.ok=false`、`calibration.shape=monotonic_decreasing`、`calibration.note` 含「校准失败」；分桶表含 `0.50-0.70`（3 条全对，accuracy/hit_rate=1.0）与 `0.85-1.00`（3 条全错，accuracy/hit_rate=0.0）；模型调用 6 次；直连 SQLite 核对 `eval_runs` 原始行 `prompt_version/set_version/samples/hits/hit_rate/calibration_ok=false`；再用 `compare_evaluations([run_id])` 只读回读该回执（`calibration_ok=false`、`samples=6`、`hit_rate=0.5`、`concurrency=1`）且不触发模型调用。
- `acc-ss-eval-2`（存在多次评测运行 → 对比两次运行 → 并排返回版本、模型、样本量与命中率，并标出零样本运行）：探针写入 4 条金标并跑 3 次 `run_evaluation`：run1 `v7/fake-model-a/concurrency=1`（低置信桶全错、高置信桶全对 → `samples=4, hit_rate=0.5, calibration.ok=true`）；run2 `v6/fake-model-b/concurrency=2`（全对 → `samples=4, hit_rate=1.0, calibration.ok=true`）；run3 `v5/fake-model-c/concurrency=1`（全部样本网关 503 失败 → 零样本：`samples_scored=0, hit_rate=null, status=no_samples, calibration.ok=false`）。直连 SQLite 核对 `eval_runs` 共 3 行且零样本行 `samples=0/hit_rate=null/calibration_ok=false`；调用 `compare_evaluations([run1, run2, run3])` 断言按序返回 3 行：run1/run2 的 `prompt_version/model/set_version/samples/hit_rate/calibration_ok/concurrency/status` 逐项一致，run3 零样本运行被列出而不隐藏（`samples=0`、`hit_rate=null`、`calibration_ok=false`、`status=no_samples`、`note` 含「无有效样本」）；对比只读不触发模型调用。

## 非目标

- 不在本包内重写兄弟仓 `fd-sentiment` 的金标评测实现或 MCP 工具（探针只真跑并核验其行为）。
- 不在本包改动 `market-annotations.json` / `market-catalog.json`（两条工具注解与「金标评测含置信度校准」描述已在基线，复核通过）。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；仅登记 `links.changes` 与 version/history。

## Impact

- 脚本：`scripts/sentiment-gold-eval-probe.py`（新增）、`scripts/test-sentiment-analysis-stories.mjs`（新增 `goldEvalProbe` 与两条场景映射）。
- 文档/规格：`openspec/changes/sentiment-analysis-gold-eval-evidence/*`、`product-blueprints/sentiment-analysis.yaml`（links + version 14 / history）。
- 不改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 等热点文件，避免与当前 main 冲突。
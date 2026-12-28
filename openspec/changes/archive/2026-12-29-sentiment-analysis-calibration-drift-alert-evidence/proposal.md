---
lane: fix
stories:
  - us-ss-calibration-drift-alert
---

# Change: sentiment-analysis-calibration-drift-alert-evidence

## Why

`sentiment-analysis` 蓝图的 `us-ss-calibration-drift-alert`（口径漂移与置信度漂移的告警：线上实际使用的 `prompt_version`/`model` 与声明不一致，或同一口径下的置信度分布在滑动窗口内显著偏移时，收到一条带差异明细/窗口与阈值数字的告警，当前 `status: draft`）实现与真跑探针已经落地（`market-annotations.json` 的 `check_drift_alerts` / `list_drift_alerts` 注解、`scripts/sentiment-calibration-drift-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的 `us-ss-calibration-drift-alert.acc-ss-drift-1` / `acc-ss-drift-2` 映射均在基线），但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为 story gap。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为，补齐 story-evidence change、场景声明与蓝图侧 `links.changes` 双侧登记，不重复实现或重构兄弟仓 `fd-sentiment` 的漂移检测/告警工具，也不把故事 `status` 手改成 verified。

## Stories

- `us-ss-calibration-drift-alert` — 口径漂移与置信度漂移的告警（r-eval / r-reviewer）。

## What Changes

1. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-ss-calibration-drift-alert.acc-ss-drift-1` 与 `us-ss-calibration-drift-alert.acc-ss-drift-2`，target 指向 `node scripts/test-sentiment-analysis-stories.mjs --story us-ss-calibration-drift-alert --scenario <id>`，expect 为 `pass`。
2. 新增 `specs/sentiment-analysis-evidence/spec.md`：补充 `us-ss-calibration-drift-alert` 的证据口径规格增量（两条场景的真跑判据 + 声明与蓝图双侧登记）。
3. `product-blueprints/sentiment-analysis.yaml`：为 `us-ss-calibration-drift-alert` 登记 `links.changes: [sentiment-analysis-calibration-drift-alert-evidence]`，version 14→15 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
4. 新增 `tasks.md` / `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-ss-drift-1`（声明 `prompt_version=v7`/`model=deepseek-v4.1-flash` → 实际记录出现 `prompt_version` 与声明不一致 → `declared_matches_actual=false` 并触发一条带差异明细的告警事件）：探针先用声明 `v6` 的真实打分入口产出 2 条 `v6` 记录（同期 `current_prompt_version` 对照 `declared_matches_actual=true`、`mismatches=[]`），再把服务声明切到 `v7`/`deepseek-v4.1-flash`；断言 `current_prompt_version` 返回 `declared_matches_actual=false` 且 `mismatches` 恰为 1 条（`field=prompt_version`、`declared=v7`、`actual=v6`、`records=2`、`sample_doc_ids={legacy-01,legacy-02}`）；经真实 `check_drift_alerts` 落 1 条 `prompt_drift` 告警事件，事件带 `differences` 差异明细（字段/声明值/实际值/条数），原文含 `prompt_version`、`v7`、`v6`、`2 条记录` 与样例 `doc_id`；`list_drift_alerts(kind=prompt_drift)` 可按 `alert_id` 与 `differences` 原样回查；重复扫描不新增事件。
- `acc-ss-drift-2`（同一口径 `prompt_version + model` 的最近 7 日窗口有 ≥30 条可统计样本、前一等长窗口可对比 → 高置信档 `confidence ≥ 0.8` 占比相对前一窗口下降达到或超过告警阈值 → 告警带两个窗口起止时间、前后分布对比与本次使用的阈值数字，阈值随告警原文打印、不设隐含默认；判据须能在真实记录上复现）：探针用真实 `score_batch` 在临时 SQLite 写入 60 条 `v7`/`deepseek-v4.1-flash` 记录（`as_of` 归窗：前窗 `2026-12-15..2026-12-21` 24/30 高置信、本窗 `2026-12-22..2026-12-28` 6/30 高置信），先用 `list_scores` 时间窗独立回读核对真实记录数与高置信条数；默认阈值（7 日窗 / 最小样本 30 / 高置信 ≥0.8 / 下降 ≥0.2）下 `check_drift_alerts` 落 1 条 `confidence_drift` 告警，断言口径、两窗起止/样本数/高置信数与占比（0.8→0.2）、前后 `confidence_histogram`/`bands` 分布、降幅 0.6（60 个百分点）、`threshold` 字段，以及告警原文同时打印两窗起止、`0.8000`/`0.2000`、`下降 0.6000`、`60.00 个百分点`、`阈值 0.20`、`本次生效阈值`、`前后分布对比`、`confidence ≥ 0.80`、`最小样本 30`；事件落库可回查且重复扫描不重复记；显式传 `drop_threshold=0.7` 不触发（`status=below_threshold` 且回显阈值 0.7），传 `0.6`（等于降幅）触发且原文打印 `阈值 0.60（60.00 个百分点，本次生效阈值）`。

## 非目标

- 不修改兄弟仓 `fd-sentiment` 的实现、不重写 `scripts/sentiment-calibration-drift-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs` 的既有判据（只核验并作为证据源引用）。
- 不改 `market-annotations.json` 的 `check_drift_alerts` / `list_drift_alerts` 注解文案，不改其他 sentiment-analysis 故事。
- 不改 `product-blueprints/sentiment-analysis.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；仅登记 `links.changes` 与 version/history。

## Impact

- 文档/规格：`openspec/changes/sentiment-analysis-calibration-drift-alert-evidence/*`、`openspec/specs/sentiment-analysis-evidence/spec.md`（归档合并）、`product-blueprints/sentiment-analysis.yaml`（links + version 15 / history）。
- 验证：沿用既有 `scripts/sentiment-calibration-drift-probe.py` 与 `scripts/test-sentiment-analysis-stories.mjs`（无代码改动）。
# 特殊流程：tide-retro gate 口径对齐 + metrics 覆盖率 + 单卡成本 RCA（2026-12-25）

授权：用户 2026-12-25 对「先修尺子 → 止血成本/时延 → 补观测 → 承诺链归属」方案回复同意，按 `docs/development-lanes.md` §十 fix 车道直接落 `origin/main`。

## 1. 修尺子：tide-retro gate 口径对齐 tide-eval/v2

问题：`tide-retro/v1` 的 `gate_pass_rate` 实际来自 `wave_reviews.verdict`（审核通过率），而 `/api/tide/eval` 的 `gate_pass_code` 来自 `task.gate_settled`（`pass / (total - ci unknown/fail)`）。同一日出现 retro 报 19%（12-24）/0%（12-25）而 eval 报 93.3%/— 的口径冲突，看板与助手因此长期误报「gate 通过率 0%」。

改动：
- `lib/tide-retro.js`：
  - `aggregateBusiness({ reviews, gates })`：`reviews`（wave_reviews）输出 `review_total/review_pass/review_pass_rate`；`gates`（task.gate_settled）输出 `gate_total/gate_pass/gate_infra_red/gate_code_fail/gate_pass_raw/gate_pass_code`。
  - `gate_pass_code = gatePass / (gateTotal - gateInfraRed)`，保留 3 位小数取值 0..1，与 eval/v2 的 `round1(percent)` 逐位一致；分母为 0（当天只有 CI unknown/fail）时为 `null`，不再冒充 0%。
  - `compareWithPrevious` / `suggestionsFrom` / `renderRetroReport` 同步改用 `gate_pass_code` + `review_pass_rate`；CI 噪声 gate 占比 ≥20% 时给出建议。
- `scripts/tide-retro.mjs`：`snapshotRetro` 查询 `task.gate_settled`，按 `detail.checks` 中 `id === 'ci'` 且 `status ∈ {unknown, fail}` 判定 `ciBad`，与 `lib/tide-eval-v2.js` 的 `verdictExpr` / `ciBadExpr` 同口径；`reportRetro` 补 `buckets` 日桶序列（`observability.html` 明细表消费的 `r.buckets` 之前根本不存在，表格永远为空）。
- `lib/facet-metric-ontology.js`：L3 指标 `retro.gate_pass_rate` → `retro.gate_pass_code`（派生关系同步）；总指标数保持 45。
- 消费面：`facet/web/public/observability.html`（tide 看板卡片与日桶表拆成「代码级 gate 通过率 / 审核通过率」并显示 CI 噪声次数）；`facet/assistant-routes.js`（塔台文本摘要同步改口径）；相关测试。

真实 PG 校验（12-25 只读查询 + `scripts/tide-eval-report.mjs --days 3 --json`）：

| 日桶 | gate_total | gate_pass | gate_infra_red | gate_code_fail | retro 新 `gate_pass_code` | eval `gate_pass_code` | `review_pass_rate` |
|---|---|---|---|---|---|---|---|
| 2026-12-23 | 41 | 40 | 0 | 1 | 0.976 (97.6%) | 97.6 | 0.12 |
| 2026-12-24 | 39 | 27 | 10 | 2 | 0.931 (93.1%) | 93.1 | 0.19 |
| 2026-12-25（partial） | 8 | 0 | 8 | 0 | null（—） | null | — |

## 2. 补观测：facet metrics snapshot 运行时覆盖率

问题：`lib/facet-metric-ontology.js` 已有 `ontologyCoverage()` 但只在单测/显式调用时生效；12-22→12-25 快照覆盖率从 33 项 ok 退化到 stale 21 项，collector 仍写 `status=ok`，无人报错。

改动：`facet/cli/metrics-commands.mjs`
- `metricsSnapshot` 采集后调用 `ontologyCoverage(Object.keys(flattenMetrics(snapshot)))`，把 `coverage` 写入快照（随 `upsertSnapshot` 持久化）并出 JSON；
- 文本模式与 `metricsShow` 在 `coverage.ok === false` 时打印 `⚠ coverage degraded: emitted=.../declared=... stale=... missing=...`；
- 保留 `ok/bucket/total` 等旧字段，`facet/cli/metrics-commands.test.mjs` 增加断言。

实测：本地真实采集 `coverage = {ok:true, emitted:33, declared:45}`（host 8 + facet-platform 12 + tide 13）；broker 降级或 tide collector 报错时会列出 stale 指标，不再静默。

## 3. 单卡成本 12-23→12-24 涨约 5 倍 RCA（PG 只读查询）

`slot_hours_per_card`：12-21 3.68 → 12-22 5.38 → 12-23 11.14 → 12-24 18.11（`/api/tide/eval`），约 5 倍。

根因证据：
1. **完成卡腰斩，而不是总时长暴涨**：`task.transition→done` 12-22=64 / 12-23=34 / 12-24=16（其中 merge done 14/6/14）；会话分钟 12-22≈20.6k / 12-23≈22.7k / 12-24≈18.5k。分母（done 卡）掉 4 倍，分子（会话时长）只掉 10%，单卡槽时被放大。
2. **CI 红 + 缺 CI 冻结循环**：`task.ci_red` 12-23=83、12-24=107 次（失败样本 `unit (shard 2/8)`、`unit (shard 6/8)` 等单测分片）；`task.skip_ci_pending` 12-24 共 1214 条（`gate_missing_ci_only`），集中在少数卡反复记事件：`tide-interrupted-task-resume` 179、`tide-deadline-sample-fixture-guard` 177、`fix-ac-oct2-allowlist-fragility` 174、`fix-ci-ci-20261222` 83。`/api/tide/eval` 7d batch：`ci_wait_cards=55`、`ci_wait_ongoing_hours=174.5`、`ci_collateral_wait_hours=307.8`。
3. **强制关波留下可再领卡**：`task.wave_forced_closed` 12-24=165 次（22:00 22 次、23:00 46 次）；`closeWave` 只记事件、不动卡状态/claim（CLI 自己提示清卡需 `tide cancel`），12-24 `cancelled` 仅 6 次，累计 `implement cancelled 337 / review cancelled 78 / verify cancelled 55` → 同一批未完成卡反复被新波次重领。
4. **会话被 stale 回收占比高**：`stale_reap` 会话 12-22 749 个/9661 min、12-23 561/10589、12-24 625/8194 min（≈44% 会话分钟）；同时 `rework_slot_share=71.9%`、`rework_claim_share=47.1%`、`noop_pct=26.8%`。
5. **审核阻塞未见下降**：`wave_reviews` 12-22 block 498/pass 47、12-23 block 269/pass 37、12-24 block 294/pass 68；24h block 原因前缀以 missing 346 / ci 343 / acceptance 311 / lint 142 / file-whitelist 126 为主。
6. 并发保持 18 不变（用户明确不得降并发）。
7. 2026-12-25 02:00 查 GitHub Actions `FindDataTechnology/platform` 当前 main run `51637824493`（head `4b4a6e7751`，01:49 CST 起）仍 in_progress 且已 6 个 job 挂：`lint → contracts → typecheck → locales → build`（facet 镜像缺 COPY：`facet/index.js` 可达模块未在 Dockerfile facet 清单，`scripts/test-facet-image-files.mjs`），unit shard 1/2/3/5/6 分别在 `lib/delivery-land-wire.test.mjs`、`scripts/test-design-tokens.mjs`、`scripts/test-facet-cli-packaging.mjs`、`scripts/test-facet-fleets-frontend.mjs`/`test/builtin-fleet-team-pack.test.mjs`/`test/facet-plugin-host.test.mjs`、`scripts/test-facet-image-files.mjs`/`scripts/tide-drive-inflight.test.mjs`/`server/tide-dispatch.test.js` 失败。CI 红不是单点：是 12-22 20:25 起持续红 + 近期 facet 改动未同步镜像清单/测试的组合；这也是 `skip_ci_pending` 洪水与 merge 卡冻结的直接上游。止血第一步应认领当前 run 的失败清单逐项修绿（先修 6 个 job 中确定性的 `test-facet-image-files`、`test-design-tokens`、CLI packaging、delivery-land-wire 等），再观察 merge 队列恢复。

止血优先级（下一批，保持 18 并发不降）：
1. 修当前 main unit CI 红（3 个 shard，12-22 20:25 起）→ 解 `gate_missing_ci_only` 对 merge 卡的连带冻结（首要，影响 55 张等待卡 / ~175h 进行中 + ~308h 连带）。
2. 治理强制关波：`closeWave --force` 后遗留卡要么 `tide cancel` 收尾、要么回队列时带重试上限/退避，避免同一卡反复重领再次无产出；同时把 `skip_ci_pending` 重复事件按卡去重（同卡同状态只记一次/或变更时记），避免事件洪水掩盖真实等待。
3. 降低 stale_reap 与 rework：核查 625 个 stale 会话的成因（spawn/超时/父任务终态）并断开 rework 闭环（review block 以可操作原因返回，减少无改动重跑）。
4. landing/merge 积压：7d `merge_backlog_cards=41` / `329.6h`、`landing_wait_weighted_share=43.6%` / p90 3026.8min；随 CI 修复后优先清 merge 队列。

## 4. 统计口径抗失真（2026-12-25 追加，回应「统计要能指导实际迭代」）

只修 gate 还不够：`slot_hours_per_card` 等「同日流式」统计会在 CI 红/强关波时被完成卡分母腰斩放大，不能单独指导迭代。本轮在 `lib/tide-eval-v2.js` 追加成本归因与干扰源指标（每日桶 + 7d batch）：

- 成本拆分：`slot_hours_per_card` 明确为「同日流式系统成本效率」；新增 `effective_slot_hours_per_card`（剔 stale_reap）；新增跨日归因成本 `slot_hours_per_card_attributed`（按当天完成卡汇总它自己的全部会话分钟 / 60 / 有会话完成卡数）与 `slot_hours_per_card_attributed_effective`（再剔 stale_reap）；`stale_reap_minutes_pct`、`attributed_stale_reap_pct`、`attributed_cards/attributed_session_minutes`。
- 干扰源：每日 `gate_infra_red_share`、`ci_pending_cards`（skip_ci_pending 按卡去重）、`forced_closed_cards`（wave_forced_closed 按卡去重）；batch 新增 `ci_skip_events`/`ci_skip_cards`、`forced_closed_events`/`forced_closed_cards`、`stale_reap_slot_hours`/`stale_reap_slot_share`。
- 实测（PG 只读）：`slot_hours_per_card` 12-21→12-24：3.68→5.38→11.14→19.26；归因后 `slot_hours_per_card_attributed` 3.32→2.76→3.72→7.20，再剔 stale_reap 为 2.01→1.61→1.70→3.38 —— 说明真正恶化是 12-24 的 2 倍而非 5 倍，其余是 CI 红（12-24 infra share 25.6%、27 卡被 CI 冻结）与 64 张强关遗留卡 + stale_reap 占会话分钟 44–58% 共同造成。7d batch：`ci_skip_events=2193` / `ci_skip_cards=56`（≈39 条/卡事件洪水）、`forced_closed_events=671` / `forced_closed_cards=377`、`stale_reap_slot_hours=763.8`（46.6%）。
- 看板 `observability.html` 新增卡片与列：流式槽时/卡、归因槽时/卡、归因剔 stale、CI 冻结卡、强制关波遗留、CI 事件/卡、stale 回收槽时等；`docs/tide-eval-observability-v2.md` §L4 已同步口径说明。
- 单测：`node --test scripts/test-tide-eval-v2.mjs scripts/test-tide-batch-metrics.mjs` 6/6 pass。

## 5. 验证与落地

- 定向测试：`node --test scripts/test-tide-retro.mjs lib/facet-metric-ontology.test.mjs facet/cli/metrics-commands.test.mjs facet/assistant.test.mjs` → 20/20 通过；`biome check` 8 个 JS 文件 0 错。
- 真实 PG 对拍：见 §1 表；`tide-eval-report.mjs --days 3 --json` 与 retro 新口径逐日一致。
- 运行面同步：`paas-tide-arch-sweep-wt`（launchd `cloud.finddata.tide-retro` / `cloud.finddata.facet-metrics` 指向的运行树）与 `paas-tide-local-wt`（facet 3155 运行树）按文件同步；重启/触发 `tide-retro` 与 `facet metrics snapshot` 后核对 `~/.facet/tide-retro-report.md` 与 `~/.facet/metrics/snapshots.json` 含新字段与 coverage。
- 后续进展（2026-12-25）：
  - `facet-metrics-ontology` / `tide-runtime-snapshot` change 已归档；L3 `retro.*` 12 项 + `commitment.*` 5 项与 L4 `blueprint_progress` 6 项已注册为 facet collector（`lib/facet-retro-collector.js` / `lib/facet-commitment-collector.js` / `lib/facet-blueprint-collector.js`），`facet metrics snapshot` 实测 coverage 56/56 ok；承诺链指标经 `tide commitment metrics --json` 读数并接入本体，承诺链硬闸仍在 `tide admit` A7 生效，完成 ontology/landing 闭环。
  - §3 止血第 1–4 项代码已落 `ffa82f7568`：公开快照泵修复（`1d4dc2548a`+`8068879730`）；`closeWave --force` 取消遗留卡并关 claim（`cancelledTaskIds`）；`skip_ci_pending` 同卡同状态去重；连续 interrupted 重试预算 3 次/指数退避 15min→2h 且跨波携带；`settleTask` 关闭每卡预算行（含 `backlog-run:…:task:` 前缀，不再漏到 stale_reap）；CI-only/infra-only 阻断判词不再触发 rework。
  - landing/merge 积压口径修正：`merge_backlog_cards/hours` 只计 `ready`/`offered`（`queued` 是计划期占位 merge 卡，等上游卡完成，不是待落地积压）；`tide reconcile --apply` 已把 14 条已归档 ready 卡（含 `add-domain-blueprints-lex--merge`）收口为 done。修正后 PG 当前真实 backlog 只剩 1 张 ready（`bl-add-acp-turn-watchdog--merge`，disposition=quarantine）。
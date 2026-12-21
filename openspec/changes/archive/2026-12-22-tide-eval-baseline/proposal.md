---
story: none
story_exempt_reason: "纯工具/测试基建：潮汐迭代的度量基建——把吞吐/质量指标口径固化成机读定义、每日快照落台账留存、对基线自动出退化判定；是巡检与持续迭代共用的观测层，不直接交付终端产品故事"
---

# Proposal: tide-eval-baseline — 潮汐有了自己的评估基准：指标口径固化、每日快照留存、对基线出退化判定

## Why（2026-12-20 用户：「没有评估基准、没有数据留存和数据展示，怎么持续迭代」）

- 现在所有「潮汐快不快 / 好不好」的数字都是每次巡检临时 SQL 现算的，不留存、无趋势、口径还随人变：
  - `tide digest --full` 只打当前窗口（12-20 02:08 读数：近 24h done 82 卡、sessions 1229、≈15 会话/卡、
    claim→settle 平均 9.3min / 中位 5.9min）；关掉终端数字就没了。
  - PG 台账 22 张表（task_events 94,112；wave_events 29,419；wave_ledger 27,185；session_budget 12,526；
    session_budget_refusals 4,293；wave_reviews 2,708；task_ledger 1,616；task_claims 969 …）里
    **没有任何一张指标快照表**。
  - 没有写下来的基线/目标：done 卡按天 12-11 67、12-12 41、12-13 17、12-14 232、12-15 155、12-16 25、
    12-17 271、12-18 120、12-19 86、12-20（至 02:00）8；sessions 12-16 2703 → 12-19 1019 → 12-20（至 02:00）265。
    哪一天算「退化」只能靠人记账；`stale_reap` 还曾被巡检读成「超时 36」（实际 24h 410 行 stale_reap、
    turn_timeout 事件 0 条）。
  - 12-15 归档的 tide-role-quality-loop（`lib/role-quality.mjs`）有按岗位质量读数，但同样只是窗口现算、
    不落盘、没基线。
  - 蓝图 story 验收 67/405（17%）、4 个零验收域，也没有随时间的变化曲线。
- 用户 12-20 的判定：「没有基准的话，怎么持续迭代呢」——潮汐的每一条机制优化（合批、槽位、预算、harness 路由）
  都需要一把「改完到底变好没有」的公共尺子；没有它，优化只能靠感觉，退化只能靠巡检员当场发现。

## What Changes

1. **口径固化（纯函数 `lib/eval-baseline.js`）**：一份机读的指标定义表 `METRIC_DEFS`
   （id、中文标签、单位、方向 up/down/info、口径说明）+ `schema: "tide-eval/v1"`；对比/基线/渲染全走纯函数：
   - `baselineOf(history, { excludeBucket, days = 7, minSamples = 3 })`：基线 = 过去 ≤7 天同指标快照的中位数；
     样本 <3 → 该指标 `insufficient-samples`（不出结论，绝不拿 0 或单点冒充基线）；
   - `compareWithBaseline(current, baseline, { regressionPct = 30 })`：逐指标
     `{ id, label, unit, direction, current, baseline, deltaPct, verdict }`；
   - `regressionAlarms(rows)`：只把 `worse` 的指标挑出来（具名告警行用）；
   - `renderBaselineTable(rows)`：人读表格（`tide metrics show` 与 `tide digest --full` 共用）。
2. **快照留存（`scripts/tide-metrics.mjs` + `tide metrics` 子命令）**：
   - 台账新增表 `tide_metric_snapshots(bucket TEXT PRIMARY KEY, taken_at BIGINT, schema TEXT, payload TEXT)`，
     PG/SQLite 双后端（`isPgBackend()` 分支；`CREATE TABLE IF NOT EXISTS`，不手改任何现有表）；
   - `tide metrics snapshot [--json]`：算「当前日桶（Asia/Shanghai）自 00:00 到 now」窗口的指标，upsert 今日行；
   - `tide metrics backfill --days N [--json]`：按台账事件时间戳回填过去 N 天（每日 [00:00, 24:00) 整窗）的
     快照，bucket 幂等 upsert——让基线上线当天就有历史可用（不用等 3 天）；
   - `tide metrics show [--json]`：最新快照 vs 前 7 天中位基线 → 表：指标 | 当前 | 基线(7日中位,n=N) | Δ% | 判定；
   - `tide metrics history [--days N] [--json]`：快照序列（看板/趋势的机读面）。
   - v1 指标（全部从现有台账可算，口径写进 METRIC_DEFS 的 desc）：
     `done_cards`(up) / `sessions`(info) / `sessions_per_done_card`(down) / `median_claim_to_settle_min`(down) /
     `stale_reap`(down) / `timeout_events`(down) / `forced_redo`(down) / `refusals`(down) /
     `refusals_max_live`(down) / `queued_cards`(info) / `ready_cards`(info) / `blocked_cards`(info) /
     `live_sessions`(info)。
   - 判定规则：direction=up 且 deltaPct ≤ -30% → `worse`；direction=down 且 deltaPct ≥ +30% → `worse`；
     反向为 `better`；其余 `ok`；baseline 缺失或 0 → `no-baseline`；样本 <3 → `insufficient-samples`；
     info → `info`。
3. **数据展示与自动留存（`tide digest` / `tide drive` 接线）**：
   - `tide digest --full` 增「评估基准」小节：每行 `指标 当前 / 基线 Δ% 判定`（只列 up/down 指标），
     数据与 `tide metrics show` 同源；`tide digest --json` 输出保持可 `JSON.parse`，新增字段不破坏现有四段；
   - `tide drive` 每拍末尾 best-effort 调一次快照：距上次快照 ≥55 分钟才写（避免每 15s 一拍刷一行），
     写完对比基线；有 `worse` 指标 → 打具名告警行 `[eval] ⚠ <metric_id> current=<x> baseline=<y> Δ=<z%>` +
     写 wave_events(kind=`drive.eval_regression`, wave_id=`drive`, detail 与上一条相同则不追加——同
     `drive.role_quality_alarm` 的原子去重形态)；快照/对比失败 MUST 只 warn、不得中断 drive 派发（try/catch 包裹）。
4. **回归测试（能红能绿）**：
   - `lib/eval-baseline.test.mjs`：中位数、minSamples 不足、up/down 两向的 worse/better/ok、baseline=0 的
     no-baseline、info 不判定、renderBaselineTable 输出含指标 id 与判定词；负例：把 minSamples 判断去掉 → 断言红；
   - `scripts/test-tide-metrics.mjs`：临时 SQLite 夹具（mkdtemp + 清 TIDE_PG_* 环境变量，不写真实
     ~/.facet/tide.db / PG）造 task_ledger / session_budget / session_budget_refusals / task_claims / task_events 行 →
     `snapshot` 写表且 payload 各指标与夹具期望值相等；重复 `snapshot` 同 bucket 不新增行（幂等）；
     `backfill --days 3` 写 3 行；`show` 在样本 ≥3 时给出 verdict、样本 <3 时打 insufficient-samples；
     `history --json` 返回按 bucket 升序的数组；
   - `scripts/test-tide-eval-wire.mjs`：`tide digest --full` 输出含「评估基准」小节且 `tide digest --json` 仍可
     `JSON.parse`；drive 的快照间隔守卫（距上次 <55min 不写、≥55min 写一次）；回归告警在 `worse` 时产出、
     detail 相同的第二次不重复写 wave_events。

## Out of Scope（本 change 不做，后续另立）

- 不做 Web 看板（Tide Board）的图表改造——本 change 的 `tide metrics history --json` 即看板机读面，图表另立项。
- 不改任何现有台账表的数据/结构；不回溯改写 task_ledger / session_budget。
- 不做自动调参/自动改 persona：退化只出告警（人/提案岗决策）。

## 判据（能红能绿）

见 `specs/tide-eval-baseline/spec.md` 的 4 条 Requirement 与各 Scenario；实现判据全部锚在
`lib/eval-baseline.test.mjs` / `scripts/test-tide-metrics.mjs` / `scripts/test-tide-eval-wire.mjs` 的
`node --test` 断言上（负例都在：样本不足不出结论、幂等不增行、失败不阻断 drive）。
# tide-eval-baseline Specification

## Purpose
TBD - created by archiving change tide-eval-baseline. Update Purpose after archive.

## Requirements

### Requirement: 指标口径是机读定义

`lib/eval-baseline.js` SHALL 导出 `METRICS_SCHEMA = "tide-eval/v1"` 与 `METRIC_DEFS`（每项含 `id`、`label`、
`unit`、`direction` ∈ {`up`,`down`,`info`}、`desc`）。v1 指标集 MUST 至少含 13 项：
`done_cards`(up)、`sessions`(info)、`sessions_per_done_card`(down)、`median_claim_to_settle_min`(down)、
`stale_reap`(down)、`timeout_events`(down)、`forced_redo`(down)、`refusals`(down)、`refusals_max_live`(down)、
`queued_cards`(info)、`ready_cards`(info)、`blocked_cards`(info)、`live_sessions`(info)。

#### Scenario: 指标表含 v1 全部定义且方向正确

- **WHEN** 读 `METRIC_DEFS`
- **THEN** 13 个指标 id 都在、每个有 label/unit/direction/desc，且 done_cards.direction=up、stale_reap.direction=down

### Requirement: 基线来自历史快照中位数，样本不足不出结论

`baselineOf(history, { excludeBucket, days = 7, minSamples = 3 })` SHALL 对每个指标取被判定桶之前 ≤`days` 天
快照的**中位数**作为基线，返回 `{ value, samples }`；`samples < minSamples` 时该指标 MUST 判为
`insufficient-samples`，MUST NOT 用 0 或单个样本冒充基线。

#### Scenario: 基线取前 7 天中位、样本不足不出结论

- **WHEN** 被判定桶之前只有 2 天有 `done_cards`、4 天有 `sessions`
- **THEN** `done_cards` 为 `insufficient-samples`；`sessions` 的 baseline 等于 4 天中位数且 samples=4

### Requirement: 与基线对比逐指标给出判定

`compareWithBaseline(current, baseline, { regressionPct = 30 })` SHALL 逐指标产出
`{ id, label, unit, direction, current, baseline, deltaPct, verdict }`，verdict ∈
{ok, better, worse, no-baseline, insufficient-samples, info}：up 方向 Δ≤-30% → worse、Δ≥+30% → better；
down 方向 Δ≥+30% → worse、Δ≤-30% → better；其余 ok；baseline 缺失或 0 → no-baseline；info → info。
`regressionAlarms(rows)` SHALL 只返回 worse 行；`renderBaselineTable(rows)` SHALL 输出含指标 id、当前、基线、Δ%、判定词的人读表。

#### Scenario: 两个方向的退化判定

- **WHEN** `done_cards`(up) 当前 50 基线 100；`stale_reap`(down) 当前 200 基线 50；`sessions`(info) 当前 10 基线 5
- **THEN** done_cards 与 stale_reap 的 verdict 为 worse 且 regressionAlarms 返回这两条；sessions 为 info

#### Scenario: 负例——基线为 0 或缺失时不给结论

- **WHEN** 某指标 baseline 为 0 或不存在对应历史桶
- **THEN** verdict 为 `no-baseline`，regressionAlarms 不包含它

### Requirement: 每日指标快照落台账表留存且幂等

系统 SHALL 在台账（PG 或 SQLite，按 `isPgBackend()` 分支）建表
`tide_metric_snapshots(bucket TEXT PRIMARY KEY, taken_at BIGINT NOT NULL, schema TEXT NOT NULL, payload TEXT NOT NULL)`
（`CREATE TABLE IF NOT EXISTS`，MUST NOT 修改任何已有表）。`tide metrics snapshot [--json]` SHALL 计算当前日桶
（Asia/Shanghai 的 `YYYY-MM-DD`）自 00:00 到 now 窗口的指标并以该 bucket upsert 一行；同日重复运行 MUST 只留一行。

#### Scenario: snapshot 写表并与夹具期望值一致

- **WHEN** 临时 SQLite 夹具里窗口内 done 卡 2 张、session_budget opened 4 行（其中 1 行 closed_at 在窗口内且
  close_reason=stale_reap）、refusals 3 条（max-live-sessions 1 条）
- **THEN** `tide metrics snapshot --json` 写 1 行，payload metrics 中 done_cards=2、sessions=4、
  sessions_per_done_card=2.0、stale_reap=1、refusals=3、refusals_max_live=1

#### Scenario: 同日重复 snapshot 幂等

- **WHEN** 同一临时台账连续跑两次 `tide metrics snapshot`
- **THEN** 快照表今日桶仍只有 1 行

### Requirement: backfill 回填过去日桶、history 提供机读序列

`tide metrics backfill --days N [--json]` SHALL 为过去 N 个整日桶（Asia/Shanghai，`[00:00, 次日 00:00)`）按台账
事件时间戳计算快照并 upsert，重复回填同一桶不增行。`tide metrics history [--days N] [--json]` SHALL 返回按
bucket 升序的快照列表（每项含 metrics 映射）。两条命令的 `--json` 输出 MUST 是单个可 `JSON.parse` 的 JSON 文档。

#### Scenario: backfill 写 N 行且幂等、history 升序

- **WHEN** 夹具上跑 `tide metrics backfill --days 3` 两次，再跑 `tide metrics history --days 14 --json`
- **THEN** 快照表共 3 行（第二次不增）；history 返回 3 项且 bucket 升序

### Requirement: tide metrics show 对基线给出判定表

`tide metrics show [--json]` SHALL 以最新快照为当前、`baselineOf`（前 7 天、minSamples=3）为基线，输出
`指标 | 当前 | 基线(7日中位,n=N) | Δ% | 判定` 表；样本不足时逐指标打 `insufficient-samples` 且退出 0；
没有任何快照时 MUST 明确报「无快照」并非零退出（不得打印全 0 的正常表）。

#### Scenario: 样本不足打 insufficient-samples

- **WHEN** 快照表只有今日 1 行
- **THEN** `tide metrics show` 对每个 up/down 指标输出 insufficient-samples 且退出码 0

#### Scenario: 无快照时报错退出非零

- **WHEN** 快照表为空
- **THEN** `tide metrics show` 输出含「无快照」且退出码非 0

### Requirement: tide digest --full 带评估基准小节且 JSON 面不变

`tide digest --full` SHALL 输出「评估基准」小节（逐行指标 id、当前、基线、Δ%、判定），数据与
`tide metrics show` 同源（走 `compareWithBaseline`）；`tide digest --json` 输出 MUST 仍可 `JSON.parse` 且原有四段字段仍在。

#### Scenario: digest --full 含评估基准小节

- **WHEN** 对同一台账运行 `tide digest --full` 与 `tide digest --json`
- **THEN** 前者含「评估基准」小节与至少一个指标 id；后者 stdout 可 JSON.parse

### Requirement: drive 每小时自动快照与退化告警——best-effort 不阻断派发

`scripts/tide-drive.mjs` 每拍末尾 SHALL 调一次评估快照（try/catch）：距上次快照 taken_at < 55 分钟 MUST 跳过；
≥55 分钟 SHALL 写当拍快照并对比基线。有 worse 指标时 SHALL 打印含 metric id、current、baseline、Δ% 的
`[eval]` 告警行，并向 `wave_events(wave_id='drive', kind='drive.eval_regression')` 写事件；detail 与上一条相同
MUST 不重复追加。快照或对比抛错 MUST 只 warn，不得影响 drive 本轮既有输出与派发。

#### Scenario: 55 分钟间隔守卫

- **WHEN** 最新快照 taken_at 距 now 10 分钟 / 60 分钟
- **THEN** 前者不写新行；后者写 1 行（bucket=now 的 Asia/Shanghai 日期）

#### Scenario: worse 产出告警且相同 detail 去重

- **WHEN** 有 done_cards verdict=worse，连续两拍各调一次快照告警（detail 相同）
- **THEN** 第一拍 drive.eval_regression 行数 +1，第二拍不增行；日志有含 `[eval]` 与 done_cards 的告警行

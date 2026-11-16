# Tasks — add-cron-session-metrics

## 1. 读数

- [x] 1.1 纯函数库 `scripts/lib/cron-session-metrics.mjs`（无 IO、无依赖）：`quantile` /
      `sessionize` / `sessionLengthStats` / `accumulationSlopes` / `peakReach` /
      `roundHighWaterStats` / `thresholdWouldRotate` / `rotationAttribution` / `rotationRate`。
      验证：`node --test scripts/test-cron-session-metrics.mjs` 12/12 绿。
- [x] 1.2 薄 CLI `scripts/cron-session-metrics.mjs`：读 `<cell>/data/data/fleets.db::member_turn_events`
      与 `<cell>/data/cron-store/jobs.json`，`--root/--threshold/--window/--json`；
      每类跳过（无库 / 无表 / 无 store）各计一个数；无数据退 2「判不出」。
      验证：见 1.4 真跑。
- [x] 1.3 用例 `scripts/test-cron-session-metrics.mjs` 12 条，每条钉一个**会改变结论**的口径
      （空样本 null、`mx<=0` 丢弃、排序、桶界、负斜率、分母只算多轮、阈值同口径、
      三条路径分开、解释不了单列、分母是执行行、非 execution 行夹中间不改归因、空分布全 null）。
- [x] 1.4 真跑（只读，pod `platform-76bf76d678-mwz82`，`/data/cells`）：
      35 个 cell（有数据 7；无库 17 / 无表 11 / 无 store 28）、1,593 轮、窗口
      `2026-11-11T06:53:55Z .. 2026-11-16T08:56:10Z`；session 631（p50 1 / p90 5、53% 单轮）；
      斜率 p50 +184；多轮 296 个里峰值 ≥89,600 的 **2** 个、≥128,000 的 **0** 个；
      单轮 p50 35,764 / p99 143,987 / max 196,791；轮换率 **37.6%**（1,275/3,389）；
      归因 上一轮失败 1,018 / 阈值 71 / 溢出 17 / **解释不了 145** / 首行 24。
- [x] 1.5 `npx biome check` 三个文件干净；`openspec validate add-cron-session-metrics --strict` 通过。

## 2. 后续（不在本 change）

- [ ] 2.1 出片后（`2e2214fed` 等批次滚上产）用本读数复算一次，把轮换率 37.6% 与
      `contextUsage.basis = "prompt_high_water"` 两处对比，作为 `rotate-cron-session-on-context-pressure`
      5.2 的解锁证据。**归档豁免：2026-11-16 依赖出片，属出片会话的排期，不在本 change 的可交付范围内。**

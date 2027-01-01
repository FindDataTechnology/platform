---
domain: tide
generated-by: manual
change-id: facet-host-slot-budget
---

# 槽位总量归 FACET：本机总额度，Tide 领取

## 问题（实测）

槽位（同时能跑多少个 ACP 槽位）一直没有作为**本机资源**被执行：

- `packages/facet-runtime/src/slot-pool.js` 里早就有 FACET 级租约池，文件头也写明
  “Tide is one consumer, not the owner”，但 `acquireGlobalSlot` 在整个仓库里**只在测试中被调用**，
  生产派发路径没有接。
- 于是每条 Tide workstream 只按自己的 `maxSlots` 派发，几条叠加就突破本机总量。
  2027-01-01 实测（Mac mini 8GB / 8 核）：`facet slots show` 报已派额度 **38**、
  超配 **26**、现场 **16–24** 个 `doubao acp serve`、load 一度 **35.7**、
  swap **9.13GB / 10GB**。
- 同一 workstream 还会在队列排空后叠新的批 run：`paradigm-consolidation`
  在 18:49 / 19:40 / 19:51 / 19:52 同时挂 4 条 run，把 4 槽变成 16 槽。
- 环境变量 `TIDE_SLOT_TARGET=18/20` 是**请求值**，机器根本撑不住；没有谁把它按本机能力裁剪，
  也没有谁保证 Σ 各 workstream 额度 ≤ 本机总量。
- **锯齿式崩溃循环（2027-01-01 20:21 实测）**：supervisor 每次重启一条被
  `paused_systemic_acp` 暂停的 run，都按该 run 记录里的 `capacity=18` 一次性铺开
  （`dispatch/logs/run-orchestration-solution-20270101-154204-1.log` 连续两次
  `"capacity":18`），18 个会话在 8GB 机器上立刻系统性失败 → 记录被暂停、包退回 queued
  → 60s 冷却后再次 18 个铺开。所以「18 槽位只有 6–7 个（有时 2 个、有时 24 个）」
  不是配置没生效，而是**同一份 18 在崩溃循环里反复冲**，任一瞬间只能活下来几个。
  同一 workstream 的 4 条 paradigm run（`...-184923 / 194005 / 195103 / 195238`）都是
  这个循环留下的空壳：4×4=16 个包全停在 queued、run 状态 `paused_systemic_acp`。


## 第二轮：陈旧 running 把本机额度吃光（2027-01-02 04:16 CST 实测）

发布后（runtime `dc2319e557` 起）泵按新规则领额度，现场收敛到 1 个在跑，但 24h 观察里发现一个漏：

- `supervisor` 把**所有记录**里 `status=running` 的包都算成占用。`~/.facet/sprint/sprint-1798700663133.json`
  是 2026-12-31T07:17Z 的一次孤儿 sprint（没有 workstreamId、runner 已死、`heartbeatAt` 停在 12-31T07:17Z），
  里面 17 个包一直挂着 `running`。于是 `runningNow = 17 + 1 = 18 ≥ 12` →
  `slotsSaturated = true` → `paradigm-consolidation` 永远 `slotBudgetExhausted`、领不到额度；
  `orchestration-solution` 的 runner 也被降成 `--capacity 1`（心跳 `slotBudget: {running:18, granted:13}`）。
  实际现场只有 1 个会话，11 个槽位空着。
- `facet slots show` 只数带 `workstreamId` 的记录，同一时刻报「在跑 1」——与 supervisor 的口径不一致。

修法（判定口径统一到「有活着的 runner 在带」）：

- `packages/facet-runtime/src/slot-pool.js` 新增 `liveRunnerSprintIds(dispatchDir)`：
  读 `workstream-runners.json` / `sprint-runners.json` / `sprint-runner.json`，`pid` 还活着才算。
- supervisor 的 `runningNow` 只累加 `liveRunnerSprintIds` 命中的 run 里 `running` 的包；
  没有活着 runner 也不属于活跃 workstream 的记录不进 `liveRecords`。
- `facet slots show` 用同一个判定：在跑只算有活着 runner 的 run；没有 runner 的 running 记为
  `staleRunning` 并单列 `staleRuns`（不再混进「名义额度」）。
- 不直接改写孤儿记录（只读判定，避免 supervisor 去改别的 sprint 的记录）。

## 方案

1. **总量归 FACET**：`hostSlotTotal()` 解析本机槽位总量，优先级
   显式 `FACET_SLOT_TOTAL`（人的决定，不裁剪）
   > `TIDE_SLOT_TARGET`（兼容旧配置，按硬件上限裁剪）
   > 硬件上限（`facetslot` 默认）。
   硬件上限 = min(⌊核数 × 1.5⌋, ⌊(内存 − 1536MB) / 512MB⌋)；8 核 8GB → 12。
2. **Tide 领额度**：`allocateSlotCapacity()` 用「已派出去还没结束」的 run 额度做占位，
   Σ 已派额度不得超过本机总量；派发侧（`facet workstream tick` 与 supervisor 起 runner）
   只能领剩余额度，领不到就返回 `slot_budget_exhausted` 等别人释放。
3. **批量叠加收口**：同一 workstream 的 refill 只在 `maxSlots` 余量内补，不再叠无限条批 run；
   supervisor 重启后沿用 run 记录里的 `capacity`。
4. **可见面**：`facet slots show` 打印总量/来源/硬件上限/已派额度/剩余/超配/租约/现场会话数，
   `facet slots leases` 只看租约文件；`facet slots show --json` 供台账与告警消费。

## 证据

- `node --test test/slot-budget.test.mjs` → 5 passed（上限换算、优先级、Σ 不超总量、超配识别）；
  `node --test test/tide-sprint-supervisor.test.mjs` → 10 passed；
  `node --test test/tide-workstreams.test.mjs` → 通过。
- 真实机器：`node facet/cli/facet.js slots show` →
  `本机槽位总量 12（硬件上限 12）；在跑 2 / 剩余 10；名义额度 38；现场 ACP 会话 2`
  （名义 38 是历史超发留下的池子上限，占额度的口径改成「真在跑的包」后不再当作占用）。
- 端到端闸门（隔离 dispatch/sprint 目录，别的 workstream 已有 2 个包在跑）：
  - `FACET_SLOT_TOTAL=2` → `{"reason":"slot_budget_exhausted","slotAllocation":{"free":0,"granted":0}}`
  - `FACET_SLOT_TOTAL=6` → `{"dryRun":true,"wouldCreate":1,"slotAllocation":{"free":4,"granted":4}}`
- `biome check` 改动文件退出码 0。

## 口径

- **占额度的是「此刻真在跑的包」**（每个 running 包 = 一个 ACP 会话），不是 run 的名义
  `capacity`；名义 capacity 是这条 run 自己的池子上限，`facet slots show` 里单列供核对。
- 已有的 run 即使本机额度被占满也要能起 runner（降到 capacity=1），避免把已派出去的活饿死。

## 不做

- 不改 runner 内部的 per-turn 行为（`acquireGlobalSlot` 语义保持）。
- 不动 `TIDE_SLOT_TARGET` 的部署默认值；本变更只提供「按本机能力裁剪 + 总量分配」。

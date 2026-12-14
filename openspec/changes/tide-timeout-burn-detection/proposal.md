---
stories: [us-tide-timeout-means-burn-not-clock]
---

## Stories

- us-tide-timeout-means-burn-not-clock

# Proposal: tide-timeout-burn-detection

## Why（用户 2026-12-15 判断 + 当日实证）

用户原话：「检查后是因为时间不够的原因被停止的，可以直接启动续跑，设置一个这样的
时间主要是判断是不是干烧或者系统问题啊」「没有跑完的话，确认下是什么问题，是可以
续跑的吧……这个机制应该比较好做吧」。

当日实证（三条代码事实 + 一次现场取证）：
1. `scripts/tide-run-backlog.mjs:4069` 进度探针只挂在 steward 岗（`watch: steward ?
   {...} : null`）——实施/评审/验证卡回合零进度采样，超时发生时 runner 分不清
   「干烧」与「在干活」。
2. `server/tide-dispatch.js:581-584` 超时直接 `break` 并结算 `turn_timeout`——回合
   已产出的进度证据被丢弃。
3. `launcher.sh:28` 全局 `TIDE_NO_RESUME=1`——续跑通道被整体关闭（12-13 的关闭
   理由正是「没有进度探针分不清死会话」，探针补上后此禁令可按进度门控放开）。
4. 现场取证：facet-slot-policy-by-pack 的 1.1 两轮「超时零交付」，但 lane 树里
   已有 `session-budget-pack.test.js`（10.9K）与两处源码修改，本地跑判据 5/5 与
   22/22 全绿——**进度真实存在，只是被钟表处决丢弃**。

## What Changes

1. 回合死线从「钟表处决」改为「干烧探测」：死线到达时先取进度采样（与 steward
   同源的 `stewardOutputSample`：白名单文件变化 ∪ 分支新提交）：
   - **无进度** → 结算 `turn_timeout`（现状语义，干烧/系统问题）；
   - **有进度** → `stop("timeout")` 收尾当前回合，记录 `turn.continued` 事件
     （含已改文件清单），用 `buildTideContinuePrompt` 续跑下一轮，受既有
     `maxRounds` 上限约束；全部轮次耗尽才结算 `incomplete`（evidence 列每轮进度，
     不伪造完成）。
2. 进度采样扩展到全部 kind（implement/review/verify）；steward 的零产出判死
   逻辑不变（它的窗口更短，是另一条规则）。
3. launcher 的 `TIDE_NO_RESUME=1` 移除；resume 改为按进度门控：`task.session`
   有 facetSessionId 且上一轮有进度证据才 resume，死会话（零进度超时）照旧新建。

## 判据

见蓝图 us-tide-timeout-means-burn-not-clock A1/A2/A3。

## Out of Scope

- 不改各 harness 的死线数值（claude 40min / doubao 20min 不变——变的是到点后的
  处置，不是到点本身）；
- 不引入「无限续跑」——maxRounds 仍是硬界；
- 不碰 conductor/子会话的预算语义。

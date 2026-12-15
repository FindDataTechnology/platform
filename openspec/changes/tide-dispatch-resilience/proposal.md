---
stories: [us-tide-dispatch-resilience]
---

## Stories

- us-tide-dispatch-resilience — 派发是制度：任何意外都有具名的退路，lane 不因单点失败空转

# Proposal: tide-dispatch-resilience — 派发制度：失败即换路、退路有阶梯

> 用户 2026-12-16 02:40：「真正好的机制，就是任务的派发制度要建好，现在支持的模式
> 不够，意外处理不够」；02:36 实例：「harness 失败了不知道换，没有一个处理机制」
> （豆包被风控 → 5 张卡冻在 offered，lane 空转 4/24）。

## Why（实测缺口清单）

今晚 02:30 的现场：5 张卡 `offered` 不动、`immediate_death_cap` 反复触发、lane 4/24。
逐个补丁（3cd2fe2 环境秒死换人）解决的是「这一次」，制度层面缺的是一张**失败类型 →
处置阶梯**的表。现有实现里散着至少七种失败，处置却只有两档（重排 / 人工）：

| 失败类型 | 现状处置 | 缺口 |
|---|---|---|
| 环境秒死（风控/凭证/启动失败） | 本 run 停止重试，卡留 offered | ✅ 3cd2fe2 补了换人；跨 run 仍靠运气 |
| turn_timeout（能力/排队） | 单次换手（busy-fallback B） | 换手后仍 timeout 无下一阶梯 |
| opening_only（模型空转） | 二连换手 | 换手后仍空转 → 无限 loop（claude 也空转时） |
| 全部 harness 都失败 | **无定义** | 卡在 offered/ready 间震荡，永远消耗槽位 |
| 卡本身坏（判据不可满足） | 无定义 | 同「全部失败」（历史上靠人发现） |
| worktree 滞后（跑旧代码） | 只有 ⚠ 日志 | lane 用旧树判据必红，空转 |
| 预算拒绝（并发/小时窗/pack 份额） | skip 等下拍 | 无饥饿告警（next-wave 有界但无具名事件） |

## What（四件）

### A. 失败分类 → 处置阶梯（数据表，一张）

`lib/dispatch-ladder.js`：`classifyFailure(event|reason) → {family, step}` 纯函数 +
**阶梯表**（每族一条有序退路，末级是「具名交人」）：

```
env_death      : 换 harness(claude) → 换 harness(codex) → 暂停 change(operator_pause 事件)
capability     : 换 harness → 拆卡（--force-redo 语义留人）→ 交人
model_loop     : 同 capability，但二连即交人（模型空转两次是卡的问题）
bad_card       : 直接交人（判据不可满足，换谁都一样）——靠 regate 连续 block 识别
stale_worktree : 修复 worktree（preserve→reset）→ 修不好交人
budget_refusal : 等下拍；连续 N 拍具名告警（drive.wave_event）
all_exhausted  : 任何族走完阶梯 → 卡落 blocked + waiting_reason=dispatch_exhausted（具名、
                 可见、不再暗耗槽位），并进 attention 读面
```

- 阶梯的执行点唯一：`resolveDispatchLadder` 在 run-backlog 派发前 + drive 规划时各调一次
  （两处同一纯函数，像 resolveCardHarness 那样禁止两份实现）；
- 每次迈步落 `task.dispatch_step` 事件 `{family, from, step, to}`——「为什么换/为什么停」
  在台账可查，不进 debug 日志。

### B. 「全 harness 都失败」的有定义结局

同一卡 env_death/capability 走完全部候选 harness 后：卡 → blocked，
`waiting_reason=dispatch_exhausted`，`evidence_ref.family=...`；inspect 输出
「派发耗尽 N」行；attention 读面直接可捞——**不再无限重派**。

### C. worktree 滞后 = 派发前置检查（不是警告）

派发前 5 秒的检查：lane worktree 落后 main 超阈值（如 50 commits）→ 自动修复
（preserve 脏文件到 `wip/<taskId>` 分支 → reset --hard origin/main）；修复失败 → 该卡
不派发，走 A 的 stale_worktree 阶梯。今晚实测两个 worktree 落后 98/902 个提交还在被
派发——lane 拿旧代码跑判据，必然空转。

### D. 读面：派发健康一屏

`GET /api/tide/dispatch-health`：失败族计数（近 24h）、每 harness 的 env_death/timeout/
opening 率、阶梯各步触发次数、耗尽卡清单。inspect 加一行摘要；facet 看板 lanes 页签顶
挂这一行。

## 验收判据

1. 阶梯纯函数：七族 × 每族正例/负例（含「已在该步不重复迈」「all_exhausted 只写一次」）。
2. env_death 全链：fixture 台账（doubao 秒死 ×3 → claude 秒死 ×3 → codex 不可用）→
   卡落 blocked/dispatch_exhausted + 三个 dispatch_step 事件 + inspect 行出现。
3. stale_worktree：造一个落后 60 commits 的 worktree + 脏文件 → 派发前自动修复成功
   （wip 分支存在、worktree 已在 main）；修复失败（只读 fs）→ 具名跳过。
4. 读数路由：GET /api/tide/dispatch-health 匿名 401、认证后字段齐；与台账真值对拍。
5. 回归：无失败事件时派发**字节等价**（阶梯不介入 = 现状）。

### E. 领取制（pull）：槽位是主体，不是投递终点

用户 2026-12-16 03:35：「槽位相当于是领取任务，而不是等任务派发到槽位」。
推制的两个结构浪费：被 sliceRound 切掉的活只进 capacityDeferred 日志（实测
33 次/拍「ranked beyond top 16」）；槽位在 lane 退出到下一拍之间空转。领取制：
drive 发布「本拍全量可领」计划（含被切下的），常驻槽位进程原子领取、跑完即领
下一条。`TIDE_PULL_MODE=1` 启用；缺省关（drive 的 spawnLane 行为逐字节不变）。
原子性 = claim 目录 O_EXCL 文件 + mtime TTL 回收（无锁服务）。

判据：mergePlan/claimableEntry 纯函数 4 例；真机验收 = 开启后 live 稳定在
槽位上限附近且 sliceRound 的 capacityDeferred 不再造成空槽。

## 不做

- 不做自动拆卡（拆卡需要人判「怎么拆」，只做到「交人 + 具名理由」）。
- 不引入新的 harness 候选顺序配置面——顺序就是优先级 priority 数组（已有）。
- TIDE_DISPATCH_LADDER=0 → 完全回滚（缺省值走阶梯；env=0 时行为=今天）。

## Open Questions

- 「全部 harness 失败」的候选集：用 harness.json priority 全序，还是只取已装且 healthy
  的两三个？（倾向全序，fail 快）
- dispatch_exhausted 的 blocked 卡要不要自动在 N 小时后重试一次（自愈窗口）？倾向不做，
  交人更诚实。

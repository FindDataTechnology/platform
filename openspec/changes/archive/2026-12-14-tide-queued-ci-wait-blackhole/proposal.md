---
stories: [us-tide-subscribe-not-poll]
---

## Stories

- us-tide-subscribe-not-poll

# Proposal: tide-queued-ci-wait-blackhole

## Why（finddata-39 22:05 实证 6 张，本机复核一致）

存在一类**永久黑洞**：卡会同时消失于所有读者的视野。

机制（代码级）：
1. 一张卡在旧波里以 queued 姿态尾随（needs 链排队）；
2. 下一轮 lane 的 reclaimAndRegister 遇 CI 未到 → 走 `skip_ci_pending`
   （scripts/tide-run-backlog.mjs:881）——**行留在原地、波不换**；
3. `offerQueuedCards` 只扫**本波**的 queued（wave-ledger listTaskLedger(waveId)
   是波域查询）——旧波已 closed，无人再 offer；
4. reader 只扫 ready + ci-only-blocked，**queued 不在扫描面**。

⇒ 状态 = `queued` + 最近事件 `task.skip_ci_pending` + 所在波 closed = 永久黑洞。
实证 6 张（含 priority 40 的 tide-reader-judge-right-tree--1.1，解 separation
假 block 的闸自己）。其中 4 张已由我直接 regate（对绿快照 e1cbc8240）救出转
done；2 张 acceptance 面仍然 block（真实判词，交 rework 属正常）。

## What Changes

两条一起，缺一不可（finddata-39 建议 a+c）：

- **a) reader 扩面（兜底，本 change 的主体）**：`judgeableTaskIds(db)` 增第三
  类——`status='queued' AND 最近事件 kind='task.skip_ci_pending'`。绿快照到来时
  它们与 ready/ci-only-blocked 同批判定，pass 即 settle（tide-regate 已接受
  queued 作为可结算态，:363）。查询从函数体内提出为导出函数：测试直接调**真
  查询**，不再重打一份 SQL（旧 test 重打 SQL 正是黑洞隐身的原因——它把
  blocked-only 的 SQL 逐字抄了一遍，看不见 queued 面）。
- **c) 波迁移（治根，留后续最小步）**：`skip_ci_pending` 时不把行留在旧波——
  本 change 只在 proposal 登记该方向与判据；实现放 2.x 卡（跑在退役阶段的
  波关闭钩子或 reclaim 路径改 wave_id）。

## 判据

1. 单测：`judgeableTaskIds` 在夹具台账上返回 ready + ci-only-blocked +
   queued-skip_ci_pending 三类；queued 但最近事件不是 skip_ci_pending 的
   **不**进集合（负例）。
2. 真跑：`node scripts/tide-ci-reader.mjs --dry-run` 的待判清单含上述 6 张
   中仍处于该状态的卡（它们已被 regate 救出，故 0 也正确——判据是 SQL 语义
   而非当刻计数；真触发由夹具保证）。

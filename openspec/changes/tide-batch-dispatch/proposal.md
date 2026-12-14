---
stories: [us-tide-batch-dispatch]
---

## Stories

- us-tide-batch-dispatch

# Proposal: tide-batch-dispatch

## Why

（用户 2026-12-15 判断 + 积压实测）

用户原话：「多个同类 card 合并执行，然后让 lane 的槽位的 harness 调用智能体，
可以有效的加快执行进度，这个机制能够实现吗？所有可以加快 change 消化的需求应该
优先的迭代」。

实测背景：在途 253 张卡 vs 真正执行 9 张（28 倍积压）；单 lane 冷启动 10-30s、
单卡回合 5-20min；当前派发是「每 change 一 lane、逐卡派发」。已有零件：
- 段常驻 worker（`lib/segment-worker.js`）：一个 worker 服务同段 N 张卡
  （lane 内复用已有实证）；
- `--changes a,b,c`：单 lane 多 change 已支持；
- tiering：卡级 harness 选择已有（acc≥3||files≥4 → claude）。

缺的：**跨 change 的智能批聚合**与**批级 harness 决策**。

## What Changes

1. `batchPlanOf` 纯函数（lib/batch-plan.js）：把候选池按「同 kind ∧ 同仓 ∧
   白名单互不冲突 ∧ needs 已满足」聚成批；批大小有上限（预算从 admit 读取）。
2. 批的 harness 按批聚合决策：批内大卡（acc≥3||files≥4）占比 >50% → claude，
   否则 doubao；整批单 harness（冷启动/凭证复用）；卡级 declared 仍最高优先
   （声明优先于批决策）。
3. drive 的派发路径：候选 → batchPlanOf → 每批一次 lane 调用
   （`--changes` 批内全部 change，段 worker 复用）；失败隔离：批内单卡失败
   不连坐（settle 逐卡，沿用现有）。
4. 审计不变：每卡独立 claimed/settled/gate 事件（批不是审计单位）。

## 判据

见蓝图 us-tide-batch-dispatch A1/A2/A3。

## Out of Scope

- 不动 review/verify/merge 段（先做 implement 段批聚合——积压主体）；
- 不做运行时动态拆批（批在派发时确定）；
- 排期岗位（我立的第三个 change tide-coordinator-scheduling）不在本 change。

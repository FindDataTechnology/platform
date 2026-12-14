---
stories: [us-slot-policy-shared-plane]
---

## Stories

- us-slot-policy-shared-plane

# Proposal: facet-slot-policy-by-pack

## Why（用户 2026-12-15 判断 + 现状核对）

用户原话：「应该靠 priority 来控制进入槽位的顺序，槽位的分配机制应该是 facet 和
packs 的共有机制，facet 可以配置槽位的分配比例和数量，packs 比如 tide 是在这
之下使用的，这样是不是更好」。

核对现状，用户判断成立，且系统已走了大半：
- **已有**（facet 面）：harness.json 的 `limits.total / perHarness / perHour` +
  `priority`（harness 次序）+ `rolePrefs`（岗位路由）；facet-kernel 五个 seam
  （harness/capability/memory/economic/work）与 session-supervise 的分级预算。
- **已有**（pack 面，tide）：`MODE_RANK`（rework=0）+ change priority + aging
  是槽位候选的排序；今晚落的 tide-rework-inline-priority 让排序真实生效。
- **缺的一层**：facet 的配额只有全局 total 与 per-harness，没有按 pack 的比例
  与数量；`session_budget` 无 pack 维度（session_id/task_id/parent_id/agent/
  opened_at/closed_at），admitSession 只按 harness 分账。多 pack 共用一台机器时
  只能抢同一个池子（实测 12-15：tide 占满全部 20 槽，其他面零配额概念）。

本 change 补的就是这一层：**比例与数量归 facet 配，准入顺序归 pack 排，两层
接口走 kernel seam**。

## What Changes

1. `harness.json` schema 增 `limits.packs: {<packId>: <maxLive>}`（缺省 = 不限制，
   单 pack 现状字节等价）；`harnessLimitFor` 增加 pack 维裁决。
2. `session_budget` 增 pack 归属（新列或 detail JSON 均可，实施岗定），
   `admitSession` 增 `max-pack-sessions` 拒绝原因（durable refusal 行照落）。
3. pack 侧不改策略语义：tide 的 MODE_RANK/priority/aging 原样——它只是在一个
   更小的配额内排序。admit 的调用链经 kernel seam（pack 实现 MUST NOT 直接
   读写 facet 配置文件）。

## 判据

见蓝图 story us-slot-policy-shared-plane 的 A1/A2/A3：配额拒与跨 pack 不互抢、
配额内 pack 自序不变（tide 42 测不回归）、每行槽位可回答归属 pack。

## Out of Scope

- 不改 harness 级配额（perHarness/perHour 原样叠加在 pack 配额之上）；
- 不做动态分配（按负载伸缩）——先做静态配置；
- 不碰 paas 侧（本 change 全在 facet 包内）。

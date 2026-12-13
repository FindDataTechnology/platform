---
story: none
story_exempt_reason: "调度机制的重复劳动守卫，产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-blocked-reclaim-guard

## Why（2026-12-14 03:30 双源取证：finddata-39 病历 + 我方台账复核）

**同因重跑烧掉一半产能**。`reclaimDecision`（scripts/tide-run-backlog.mjs:644）对任何
非 done 状态一律 `reclaim`（删行重注册）——包括刚 settle 为 `blocked` 的卡。于是：

1. implement 卡因确定性判据失败 → settle blocked（结算写入完好，lane 跑满整回合）。
2. change 里其余卡 needs 挂在它上面 → drive 的 pool 轮仍判定有 nonMerge 活 → 每轮起 lane。
3. runner 进 lane 后 reclaim 同一张 blocked 卡 → 原位重跑 → 同因再 blocked。

实测：`bl-edge-entry-multi-live--1.1` 1 小时 4 次 blocked 回合（每次 ~6min，同卡烧
24min/h），`bl-add-acp-turn-watchdog--4.2/merge` 同形 ×4；近 1h 台账 85 次会话开启
vs 35 张卡结算，重复率 3-4 倍。另有 3ms 会话族（admit 后立即关，同一 parent 下重试
到 children 10 上限，卡挂 offered）——同根：重试循环没有「同因」判断。

与 add-judge-verdict-idempotency 的关系：那个管**判官卡**的同 verdict 连打；本变更管
**实施/合并卡**的 blocked 同因重试。两者共享「树未变则不重跑」判据，互补不重叠。

## What Changes

1. **`reclaimDecision` 增加 blocked 守卫**：`blocked` 卡在树未变（`git log -1 -- openspec/changes/<change>/` 早于该卡最近 blocked 事件）且非 `--force-redo` 时返回
   `"skip_blocked"` → 保留 blocked 行、打印一行原因、不重注册。树变了仍走 reclaim。
2. **drive 的 pool 轮跳过「前置全 blocked」的 change**：`planRound` 对 nonMerge 卡全部
   needs 挂在 blocked 前置上（且树未变）的 change 不再起 lane，记一条 skip 原因
   （防止空转 lane 反复 spawn —— a2 病历第 2 步）。
3. **3ms 会话重试封顶**：同一 run 内同一卡的 admit→立即 settle(<1s) 连续 ≥3 次 → 停止
   重试并留 offered + 事件，不再打 children 上限（`max-children-per-session` 恒拒
   实测见 tide-run-backlog.mjs:3453 注释）。

## 判据

- 正例：blocked 卡、树未变、第二次 run → skip_blocked（行保留、事件记 skip 原因、无新会话行）。
- 负例：树在 blocked 后变了 → reclaim 照旧；`--force-redo` → 照旧。
- 3ms 重试：同一 run 第三次立即死亡的会话后不再重试，卡留 offered。

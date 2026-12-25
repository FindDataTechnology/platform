---
stories: [us-tide-budget-and-whitelist]
---

## Stories

- us-tide-budget-and-whitelist

# Proposal: facet-slot-classes — 槽位有类型：紧急任务可透支，不被普通负载饿死

## Why（用户 2026-12-21 22:5x 提出）

「槽位应该是有类型的，因为经常发生开发的时候需要槽位、没有的情况。」

实测形态（当晚）：两张 merge 卡（`bl-fix-ac-oct2-allowlist-fragility--merge` /
`bl-morning-brief-fleet--merge`，admit 均通过、判据真绿）连跑两轮 steward
都被 `max-live-sessions`（live=17/18）拒。而一张 merge 卡能一次清掉最多十几张
队列卡——杠杆率最高的卡，恰恰排在普通 implement 卡后面饿死。

现有 `session_budget` 已经有 `pack` / `agent` 两列参与限流（`liveForPack` /
`liveForHarness`），缺的不是「按类型分槽」的骨架，是**类标签与透支语义**。

## What Changes

1. **加列 `slot_class`**（`normal|merge|emergency`，nullable = normal）到
   `session_budget` 与 `session_budget_refusals`，走既有 `ensureSessionBudget*`
   增量迁移形态（ALTER TABLE ADD COLUMN，零重写）。
2. **透支语义**：`admitSession` 增加 `slotClass` 入参与 `maxEmergencyLive`
   （env `TIDE_SESSION_MAX_EMERGENCY_LIVE`，默认 = maxLive × 1.15 向下取整）。
   判定顺序：`normal` 卡仍受 `maxLive` 硬墙；`merge`/`emergency` 卡的上限是
   `maxEmergencyLive`。普通卡永远不能占用透支额度（否则透支立刻被填满）。
3. **卡 → 类**：`--steward` 回合的 merge 占位卡 = `merge` 类；`tide-slot-runner`
   与 `tide-run-backlog` 的 admit 调用传 `slotClass`。
4. **判据可见**：`tide budget status --json` 输出 `live / liveByClass /
   emergencyHeadroom`；refusal 行带 `slot_class`，能直接读出「谁被拒、以什么类」。

## 不做

- 不做「划死 N 个槽只给紧急」——平时空转，8GB 机上浪费；透支式等价且不常驻占用。
- 不改 `maxLive` 本身的默认值（物理上限归 `harness.json` / env，见
  `tide-node-memory-budget`）。
- 不让 `emergency` 类绕过小时窗（`maxNewPerHour` 照常判）——透支的是**并发**，
  不是**速率**。

## 判据

- 正例：live = maxLive 时 `normal` 卡被拒（reason `max-live-sessions`），
  `merge` 卡被放行；放行后 `liveByClass.merge === 1`。
- 负例：`merge` 卡也不能超过 `maxEmergencyLive`（继续拒，reason 同样具名）。
- 负例二：`normal` 卡不得借用透支额度（live 已达 maxLive 时仍拒）。
- 回归：不带 `slotClass` 的旧调用路径行为完全不变（全部按 normal 判）。

---
story: none
story_exempt_reason: "波次恢复 CLI（G8）——机制面"
---

# 提案：tide-wave-recovery-cli —— 波次恢复的一等命令（G8）

## Why

2026-12-12 b7 的挂死实录暴露「波次与卡片的恢复只能动 DB」：

1. **无 `tide wave close`**：G7 的同步阻塞让 SIGTERM 不可达，kill -9 后波次留 open；恢复只有 `sqlite3 UPDATE wave_ledger`（今晚实测多次）。
2. **cancel 一卡 ≠ 关波**：1.2/1.3 queued 时波次保持 open（语义未明说）。
3. **手工 SQL 恢复路径不完整**：b7 第二次 kill -9 后手工 SQL 只改了 wave/task 没关 claim → 重派撞 `claim_active`。`cancelTask` 本身有 CAS 关 claim（lib/wave-ledger.js:1763）——洞在「操作员必须靠 SQL 恢复」这个形态本身。
4. **无 remote 仓 CI unknown**（已由 tide-runtime-truth 的 not_applicable 解决，本 change 不重复）。

## What Changes

- **`tide wave close <waveId> [--force]`**：幂等；有非终态卡时**拒绝并点名**（列 taskId+status），`--force` 才强关（记 `task.wave_forced_closed` 事件带操作者）。
- **`tide cancel` 后的波次语义显式化**：cancel 最后一卡时自动关波（记事件）；仍有非终态卡则保持 open 并在 `tide status` 的波次行标 `[open: N 卡未终态]`。
- **恢复命令全覆盖**：wave close / card cancel / requeue（G9 另卡）三条 CLI 覆盖全部今晚手工 SQL 场景——**操作员不再需要写 SQL**。
- **`tide status` 波次行**：open 时附「还有哪些卡非终态」一行。

## Impact

- `scripts/tide.mjs`（wave 子命令）、`lib/wave-ledger.js`（closeWave 的 refuse-unless-force 分支已部分存在，补事件与 CLI 面）。
- 与 G7（async spawn 根修）互补：G7 让 SIGTERM 可达后，这套 CLI 是人工恢复的兜底。

## Stories

- 无（机制 change；beneficiary 是所有操作员）。

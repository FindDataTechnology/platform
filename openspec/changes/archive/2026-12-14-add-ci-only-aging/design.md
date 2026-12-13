# Design: add-ci-only-aging

## Architecture

```
lib/ci-only-aging.js           // 纯函数：isBirthGate, classifyCiOnly, agedCiOnly
    ↑
scripts/tide-drive.mjs         // 收集 ci-only 行 → agedCiOnly → planRound 输出独立 skip 理由
```

## Data Flow

1. **收集阶段**（池过滤，`!stewardMode && !reworkMode`）：
   - 遍历各 change 的 `c.cards`，对 `ready/offered` 卡调用 `latestGateOf(taskId)`。
   - `latestGateOf` 已读取 `task_events.at`（gate 写入时刻），返回 `{verdict, missing, at}`。
   - 命中 `ciOnly = verdict !== "pass" && missing.length === 1 && missing[0] === "ci"` 的卡：
     - 从 `c.cards` 中移除（不进 pool planner）。
     - 记入 `ciOnlyRows: {taskId, changeId, gateAt: g.at}`。

2. **分类阶段**：
   - `sessions = sessionOpenedAts()` 从 `session_budget` 读 `MIN(opened_at)` per task。
   - `c.ciOnlyStale = agedCiOnly(ciOnlyRows, {now: Date.now(), sessions})`。
   - `agedCiOnly` 内部：`classifyCiOnly` → 排除 `isBirthGate` → 按 `ageMs` 降序 → 只留 `stale=true`。

3. **输出阶段**（`planRound`）：
   - `nonMerge.length === 0` 分支：
     - `c.ciOnlyStale.length > 0` → `skip.push({changeId, reason: \`ci-only stale (${hours}h, ${len} card(s))\`})`
     - 否则回退 `no non-merge work pending (steward/CI owns the rest)`。

## Constants

| 常量 | 值 | 来源 |
|------|-----|------|
| `DEFAULT_STALE_AFTER_MS` | `4 * 60 * 60 * 1000` (4h) | 巡检：最久 7.6h、次久 6.6h，4h 为合理首档线 |
| `BIRTH_GATE_TOLERANCE_MS` | `1000` (1s) | 巡检三例：6/8/10ms，留 1s 余量 |

## Functions

### `isBirthGate(gateAt, openedAts[])`
- `gateAt` 与任一 `openedAt` 差值 `< 1s` → true。
- 实测三例：8ms, 10ms, 6ms 均命中。

### `classifyCiOnly(rows, {now, staleAfterMs, sessions})`
- `rows: [{taskId, changeId?, gateAt}]`
- 返回同形状 + `ageMs, excluded, stale, reason`。
- `excluded = isBirthGate(gateAt, [openedAt])`。
- `stale = !excluded && ageMs > staleAfterMs`。
- `reason`: `excluded ? "birth-gate excluded" : stale ? "ci-only stale" : "ci-only waiting"`。
- 纯函数，不 mutate 入参。

### `agedCiOnly(rows, opts)`
- `classifyCiOnly` → `filter(!excluded)` → `sort(b.ageMs - a.ageMs)`。
- 仅返回真正在等 CI 且已超龄的卡，最老在前。

### `sessionOpenedAts()`
- 读 `session_budget(task_id, opened_at)`，取 per-task `MIN(opened_at)`。
- 返回 `Map<taskId, openedAt>`。

## Integration Points

- `scripts/tide-drive.mjs:44` 导入 `agedCiOnly`。
- `scripts/tide-drive.mjs:398-428` 收集 `ciOnlyRows` 并分类挂 `c.ciOnlyStale`。
- `scripts/tide-drive.mjs:280-287` `planRound` 输出独立 skip 理由。

## Test Strategy

| 测试 | 命令 | 覆盖 |
|------|------|------|
| 纯函数单测 | `node --test lib/ci-only-aging.test.mjs` | 5 例：超龄 stale、出生门 excluded、fresh waiting、4h 边界、agedCiOnly 排序去重 |
| drive 干跑 | `node scripts/tide-drive.mjs --dry-run --json` | 观察 `skipped[].reason` 出现 `ci-only stale (Xh)` |
| 回归 | `node --test server/tide-task-plan.test.js` | 50/50 绿（F11 无回归） |

## Open Questions

- 4h 阈值是否需环境变量化？（暂定常量，后续若需调整再暴露 `TIDE_CI_ONLY_STALE_AFTER_MS`）
- `ci-only stale` 后续是否接入 block/人工升级？（本 change 只做读面可辨，升级动作留后续 change）
- birth gate 判定是否需更严格（如要求 gate.at < session.opened_at）？（当前对称容差 1s 已覆盖巡检三例，够用）
# Design: add-judge-verdict-idempotency

## Context

当前 tide 驱动器在判官 verdict 为 `block` 时仅通过池过滤器（`scripts/tide-drive.mjs:339-356`）阻止 judge 卡再次入池，但在 `planRound`（`scripts/tide-drive.mjs:172-226`）中：所有 implement 卡 done 时，rework 模式要么循环要么空转，**从不升级**。导致同一 change 同一 verdict 可无限重复——实测 13× block streak（`bl-acp-harness-execute-rollout--verify`，树未变、无 rework 事件）。Memo B3 要求：连续 N=2 同 verdict → 强制 escalate 事件，不再派判官、不重跑实施。

`lib/wave-ledger.js:656` `recordReview` 每回合追加行（round 自增），streak 直接可数。`git grep "task.escalated"` 零命中——升级机制完全缺位。

## Goals / Non-Goals

**Goals**
- 同 change 同 task 同非-pass verdict 连续 N=2 且树未变 → 写单条 `task.escalated` 事件，打印人类行，不再派判官、不重跑实施。
- 树在首次 block 后有提交 → 保持现有 rework 语义（新树得新 verdict）。
- `planRound` 保持纯函数；树变化检测在调用方（`main()`）完成。
- 无 ledger schema 变更；旧行读取正常；streak 数据缺失时模式惰性（fail-open）。

**Non-Goals**
- 不引入新 task 状态（escalation 为事件）。
- 不改变判官 verdict 取值集合（pass/block/…）。
- 不处理人工介入后的自动恢复（留待后续 change）。

## Decisions

### D1: Pure function `verdictStreak({ reviews, taskId })` in `scripts/tide-drive.mjs` — exported

- **Input**: `reviews` — 按 `id` 升序的 review 行数组，每行 `{taskId, verdict, at}`（`at` 为 ISO 时间戳或 epoch ms）；`taskId` — 目标任务 ID。
- **Output**: `{ verdict, streak, firstAt, lastAt }` —— `taskId` 上**尾部**连续相同非-pass verdict 的运行段；若尾部 verdict 为 `pass` 或无行 → 返回 `{ verdict: null, streak: 0, firstAt: null, lastAt: null }`。
- **Rules**:
  - 仅统计 `verdict !== "pass"` 的行。
  - 从数组末尾向前扫描，连续相同 `verdict` 计数；遇到不同 verdict 或 `pass` 即停止。
  - `firstAt` = 该段首行 `at`，`lastAt` = 该段末行 `at`。
- **Location**: `scripts/tide-drive.mjs` 顶层导出，供测试与 `main()` 调用。

### D2: Tree-change gate — `treeChangedSince` computed in `main()`

- **Caller-side helper** in `main()`: 对每个有 streak 的 change，执行
  ```js
  const { stdout } = await execa("git", ["log", "-1", "--format=%ct", "--", `openspec/changes/${change}/`]);
  const lastCommitTs = stdout.trim() ? Number(stdout.trim()) * 1000 : null; // epoch ms
  const treeChangedSince = lastCommitTs && lastCommitTs > streak.firstAt;
  ```
- 将 `c.streak = { taskId, verdict, count: streak.streak, firstAt: streak.firstAt, lastAt: streak.lastAt, treeChangedSince }` 传入 `planRound`。
- `planRound` **不**执行 git 调用，保持纯函数。
- **Fail-open**: `lastCommitTs === null`（repo 无提交或路径不存在）→ `treeChangedSince = false`，不升级，回退现有行为。

### D3: `planRound` gains mode `"escalate"`

- **Trigger**: `c.streak.count >= 2` **且** `!c.streak.treeChangedSince` **且** 判官工作待决（即：有 judge 卡且 `judgementPending === true`）。
- **Behavior** when mode === `"escalate"`:
  1. **不**生成任何 judge lane dispatch（pool 过滤器不再需要额外逻辑，因 mode 不会把 judge 卡放入 ready）。
  2. **不**触发 implement 卡 rework/force-redo。
  3. **写单条** `task.escalated` 事件：`ledger.append({ kind: "task.escalated", taskId: c.streak.taskId, payload: { reason: "verdict-idempotent", taskId: c.streak.taskId, verdict: c.streak.verdict, streak: c.streak.count }, at: new Date().toISOString() })`。
  4. **打印**人类行：`[escalate] change=<change> task=<taskId> verdict=<verdict> streak=<count> — tree unchanged since first block`。
  5. **幂等**: 写入前读取该 taskId 最新事件；若最近一条 `task.escalated` 已携带同 `reason` 且 `streak >= c.streak.count` → **不再写入**（避免每回合重复落账）。

### D4: Threshold N=2 per memo; tree change preserves rework path

- `N=2` 硬编码在 `planRound` 的触发条件 `c.streak.count >= 2`。
- `treeChangedSince === true` 时：`planRound` 照常进入 `verdictBlocked` / rework 模式——新树得新 verdict，无升级。

### D5: Escalation is an EVENT, not a status change

- 卡的 ledger 状态（`claimed`/`done`/…）**不变**。
- `task.escalated` 仅为审计轨迹；人工（或后续机制 change）决定后续处置（如人工 review、调整 gate、重置 verdict 等）。
- 不发明 `escalated` task 状态。

## Risks

| Risk | Mitigation |
|------|------------|
| 合理不可修复的 block（如 env-gated verify）在 2 回合后升级而非空转 | **Intended** — escalate 事件可见（`tide events <taskId>`），人工介入入口明确。 |
| Git 时间戳缺失（裸仓、浅克隆、路径无历史）→ `lastCommitTs === null` | Fail-open：`treeChangedSince = false`，**不升级**，回退现有 rework/空转行为。 |
| `task.escalated` 重复落账每回合 | D3 幂等检查：仅在最新 escalated 事件的 `streak < 当前 streak` 时写入。 |
| 旧 ledger 行无 `streak` 字段 | 纯函数 `verdictStreak` 仅读现有 `verdict`/`at`/`taskId`，旧行天然兼容。 |

## Migration

- **无 ledger schema 变更** — 现有 `wave_reviews` 行含 `taskId, verdict, at, round`，`verdictStreak` 直接可用。
- **无数据回填** — streak 在运行时由现有行计算得出。
- **模式惰性** — 未提供 `c.streak` 或 `c.streak.count < 2` 时，`planRound` 按现有逻辑跑（rework 或空转），零破坏。
- **部署顺序**：先合并 `scripts/tide-drive.mjs`（含导出函数与 `planRound` 新模式），再跑验收测试；无需协调迁移。

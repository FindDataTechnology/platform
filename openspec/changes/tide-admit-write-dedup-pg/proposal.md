---
story: none
story_exempt_reason: "纯工具/测试基建：tide admit 的写时去重（write-on-change）在 PG 后端因 jsonb 键序重排失效，每拍为每个 open change 重写一条 task.merge_admission 事件——机制面，产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-admit-write-dedup-pg — merge_admission 的 write-on-change 去重在 PG 上失效，改成键序无关比较

## Why（2026-12-20 08:37–09:00 巡检 #27 实测）

`tide admit` 每拍（drive tick）对每个 open merge change 跑一次。`scripts/tide.mjs` 的 `recordEvent` 里有 write-on-change 折叠：
`JSON.stringify({ ...prev, waveId: undefined }) === JSON.stringify({ ...detail, waveId: undefined })` 相等才跳过写入
（注释：2026-12-15 一次 10 分钟 378 条 / 53 个 target，占 task_events 写入 62%，耗尽 sqlite 10s busy_timeout）。

实测（PG `task_events` 只读，`psql` 直查）：

- `task.merge_admission` 每小时条数：12-19 20 时 3 → 12-20 01 时 1413 → 06 时 3408 → 07 时 **4411** → 08 时（到 08:41）3159；
  最近 60 分钟 **4511** 条，涉及 ~92 个 task（每个 ~70 条/小时 ≈ 一拍一条）。
- 最近 60 分钟 `task_events` 全部 kind 里 `task.merge_admission` 排第一（4511；第二名 `task.skip_ci_pending` 217）。
- `task_events` 现 114,417 行 / 167 MB（≈1.4 KB/行）；按 4500 条/小时 ≈ 6 MB/小时、150 MB/天 持续增长。
- 连续两条 merge_admission 的 detail **内容完全相同**（逐字段 diff 为空，序列化长度同为 796 字节），只有顶层键顺序不同：
  - 代码构造（`server/tide-task-plan.js` `mergeGateFor` 的 `const detail = { changeId, ok, missing, evidence, envGatedPending, verifySource, nextActions, gateDowngrades }`，`recordEvent` 再 `{ ...detail, waveId }`）；
  - PG 读回（`lib/tide-sync-db` 读 jsonb，规范键序）：`["ok","waveId","missing","changeId","evidence","nextActions","verifySource","gateDowngrades","envGatedPending"]`。
- 结论：`JSON.stringify` 对键序敏感 → 去重在 PG 后端**从不命中** → 每拍每 target 写一条。

## What Changes

1. `scripts/tide.mjs` 的 `recordEvent`（只针对 `task.merge_admission` 的 write-on-change 折叠）：改成**键序无关**的深比较
   （对象键排序后再序列化；递归处理嵌套对象；数组保持顺序；仍忽略 `waveId`，undefined 值照旧忽略）。
   其它 kind 的写入行为不变。
2. 新增回归测试 `scripts/test-tide-admit-dedup.mjs`：
   - 同一 detail 两种键序（模拟 jsonb 规范序 vs 代码构造序）→ 判「相同」→ 不求值写事件；
   - detail 任一字段变化（`missing` 多一项 / `ok` 翻转）→ 判「不同」→ 必写；
   - 嵌套对象键序不同 → 仍判相同；数组顺序不同 → 判不同。
   （改前必红：测试文件不存在。）

## Non-goals

- 不清理已写入的历史 merge_admission 行（另议）。
- 不改 `mergeGateFor` 的判定逻辑、不改 `waveId` 语义、不改 sqlite 后端。

## Risks

- 深比较遇到 undefined / 特殊类型：detail 是 JSON 可序列化对象；undefined 值忽略、数组按序比较。
- 读回类型漂移（如数字变字符串）仍判不同（保守：多写一条，不漏写）。
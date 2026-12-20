---
stories: [us-tide-pull-plan-priority-fidelity]
---

## Stories

- us-tide-pull-plan-priority-fidelity

# Proposal: tide-pull-plan-priority-fidelity — 被 sliceRound 切下的条目必须保留 mode/priority，tide prioritize 才能在领取制计划面生效

## Why（2026-12-19 巡检 #7/#8 实测）

- 巡检 #7（13:37–13:58）：对 `tide-budget-backfill-task-id`、`tide-story-gate-reads-main` 执行
  `tide prioritize --change <id> --level 100` rc 0，`sqlite3 -readonly ~/.facet/tide.db "SELECT task_id,status,priority FROM task_ledger WHERE change_id IN (…)"`
  显示 6 张卡 priority=100；但之后三拍 `~/.facet/dispatch/pull-plan.json` 里两条仍 `priority: 0`、
  seq 19/20（排在一串 priority 0 条目之后）。
- 巡检 #8（14:37–15:0x）复核：pull-plan 48 条 **全部 priority 0**（`node -e 'const p=require(os.homedir()+"/.facet/dispatch/pull-plan.json"); ...'`），
  `tide-story-gate-reads-main` seq 18、`tide-lane-seed-change-dir` seq 42、`tide-ghost-change-dispatch-guard` seq 43、
  `tide-budget-backfill-task-id` seq 44 —— 提权 100 在计划面不可见。
- 代码读点（scripts/tide-drive.mjs）：
  - 1119–1122 行 `sliceRound` 的 `const capacityDeferred = deferred.map((p) => ({ changeId: p.changeId, reason: … }))`
    **只回 changeId/reason，丢掉 mode 与 priority**；
  - 2687 行 `planned.map((p) => ({ changeId, mode: p.mode, priority: p.priority ?? 0, … }))` 原样带出；
  - 2688 行 `capacityDeferred.map((p) => ({ changeId, mode: p.mode ?? "pool", priority: p.priority ?? 0, … }))`
    只能取到缺省 pool/0；
  - 常态 free=0（20 条 `session_budget` `task:undefined:*` 泄漏行占满 24 live，见 #6 立项
    `tide-budget-backfill-task-id`）时 `planned` 恒为空、pull-plan 条目全部来自 capacityDeferred →
    `mergePlan`（scripts/lib/pull-plan.mjs）按 `MODE_ORDER → priority desc → seq asc` 排序时每一条都是
    pool/0，提权完全失效：泄漏修复 change 明明已 prioritize 100，仍排 40 多条之后轮不到槽位（#7/#8 实测）。
- 检索现有 change（openspec/changes 与 archive）无 coverage：`tide-dispatch-resilience` 只在 tasks.yaml
  的 pull-mode 说明里提到「drive 发布含 capacityDeferred 的全量计划」，未涉字段保真；
  `tide-priority-crosses-rank` 只修 `rankDispatchable`（ranked 层），pull 计划层是另一条链路。

## What Changes

1. `scripts/tide-drive.mjs` `sliceRound`：`capacityDeferred` 条目保留原 ranked 条目的 `mode` 与 `priority`
   （`{ changeId, mode: p.mode, priority: p.priority ?? 0, reason }`）——`planned` 的字段面不变；
   2688 行映射随之取到真值（无需改动 `?? "pool"` / `?? 0` 的缺省语义）。
2. 新增回归 `scripts/test-pull-plan-priority-fidelity.mjs`：
   - A1 `sliceRound` 切下（free=0）的条目带真 priority/mode：`{changeId:"prio",mode:"pool",priority:100}`、
     `{changeId:"rw",mode:"rework",priority:0}` 在 capacityDeferred 里 priority 分别 100/0、mode 保留；
   - A2 用 drive 同款映射（`{changeId, mode: p.mode ?? "pool", priority: p.priority ?? 0, at, repo}`）喂
     `mergePlan` 后：`prio`（priority 100）排在 `low`（priority 0）之前，即 `tide prioritize` 在计划面生效；
   - A3 回归：priority 相同的条目仍按 seq（到达顺序）排；`planned`（free>0 切片）内容与顺序不变。
   - 突变自证：把 capacityDeferred 映射改回 `{ changeId, reason }` → A1/A2 红。
3. 不做：不改 `mergePlan` 排序键与 TTL；不改 slot worker 领取逻辑；不改 ranked/rankDispatchable。

## 判据

`node --test scripts/test-pull-plan-priority-fidelity.mjs` 全绿；`node --test scripts/test-tide-drive.mjs` 回归仍绿。
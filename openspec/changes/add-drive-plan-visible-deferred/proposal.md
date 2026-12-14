---
story: none
story_exempt_reason: "drive 计划 JSON 读面契约——调度读面/planner 行为变更，机制面 change，产品故事由后续产品 change 声明"
---

# Proposal: add-drive-plan-visible-deferred

## Why

调度岗 2026-12-12 首轮巡检（`openspec/changes/tide-dispatcher-inspection/notes/inspection-2026-12-12.md` §二「可疑项 2」与「机制缺口」1/2）指出两个读面缺陷：drive 计划把「有活干、没槽」渲染成「无事可做」；ci-only-pending 被折进「只剩 merge」的兜底理由。

2026-12-13 13:12 在本卡执行树（HEAD `35c2b6580`）只读复测，缺口仍在且更大：

```bash
node scripts/tide-drive.mjs --dry-run --json        # free=0, planned=[], skipped=14
sqlite3 ~/.facet/tide.db "SELECT DISTINCT change_id FROM task_ledger \
  WHERE status IN ('ready','queued','offered') AND change_id IS NOT NULL;"   # 49 条
# planned ∪ skipped 去重后只点名 14 个 change → 35 个有活干的 change 完全不可见
```

2026-12-13 提案岗在 HEAD `dacb8439` 再测一次（同一判据，真台账），缺口未变：

```bash
node scripts/tide-drive.mjs --dry-run --json \
  | 解析顶层键                                           # db,stewardMode,harness,free,planned,skipped,dryRun
                                                         # free=0, planned=0, skipped=16
                                                         # 顶层无 deferred 键
# skipped 理由直方图：no non-merge work pending 9 / in flight 6 / archived 1
```

`free=0` 而 `planned=0`、`skipped` 里 6 条是 in flight、9 条是 merge 兜底——**没有任何字段记录「有活干、只是没槽」**。这正是本 change 要补的读面。

根因在 `scripts/tide-drive.mjs:631`：

```js
const planned = filtered.slice(0, Math.min(limit, free));
```

`filtered` 中被切掉的候选既不在 `planned`（只含 slice 结果），也不在 `skipped`（skip/heldBack 在 slice 之前生成），读面于是把「被槽挡住」显示为不存在。巡检当时的样本是 12 条，今天同一判据在真台账上触发 35 条。

第二处（巡检缺口 2）：`scripts/tide-drive.mjs:487-488` 在 pool 态把 ci-only 卡静默移出 `c.cards`（`const ciOnly = ...; return !ciOnly;`），随后 `scripts/tide-drive.mjs:349` 对所有「非 merge 活卡为 0」的 change 统一写 `no non-merge work pending (steward/CI owns the rest)`——读面分不清「等 CI」与「只剩 merge」，每轮都要回查台账。HEAD `dacb8439` 的 dry-run 里这条理由仍占 9 条。

第三处（本卡新增取证）：`latestGateOf`（`scripts/tide-drive.mjs:145-159`）只返回 `{verdict, missing}`，**不返回 gate 写入时刻 `at`**。因此本 change 的 `oldestGateAt` 在其落地时恒缺，`ciOnlySkipReason` 必须支持退化形态 `ci-only pending (N card(s))`；补齐 `at` 是 `add-ci-only-aging` 的前置（该 change 明确「`latestGateOf` 补充读取 `task_events.at`」）。退化形态已写成 spec 的独立 Scenario，避免只剩带 oldest 的单一形态。

负向对照：free 充足时不应产生 deferred；已被 in-flight 守卫拦下的 change 已有 `in flight` 理由，不得重复计入 deferred。两条都写进 spec 的 Scenario。

## What Changes

- **deferred 档**：`main()` 在算出 `free` 后，把 `filtered` 中未进 `planned` 的候选写入顶层 `deferred: [{changeId, mode, reason}]`，`reason` ∈ `no free slot` / `round limit`；人读输出同步打印。`planRound` 保持纯函数与现有签名。
- **ci-only 独立理由**：pool 态过滤 ci-only 卡时按 change 记 `{count, oldestGateAt}`；`planRound` 对「只剩 ci-only」的 change 写 `ci-only pending (N card(s), oldest Xh)`，不再折进 merge 兜底理由。超龄阈值由 `add-ci-only-aging` 在其上追加，本 change 不实现阈值。
- 不改 dispatch 行为、不改台账状态、不写事件——只补读面字段与理由。

## Impact

- `scripts/tide-drive.mjs`：`deferred` 汇总（main）+ ci-only 计数（过滤处）+ `planRound` 一处 skip 理由。
- `lib/drive-plan-visible.js`（新）+ `lib/drive-plan-visible.test.js`（新）：纯函数 `computeDeferred` 与 `ciOnlySkipReason`。
- `scripts/test-tide-drive.mjs`：既有 drive 回归扩到覆盖 deferred/ci-only 两态。
- 兼容：`planned`/`skipped` 形状不变，只增 `deferred`；旧读者忽略新键即可。
- 执行树 HEAD `35c2b6580`；远端 main 基线 `c92de345b90ebc867189a377fcc583ea60f6c7eb`（本卡派发基线）。

## Out of Scope

- 不实现 ci-only 老化阈值（`add-ci-only-aging`）。
- 不改 reserved 槽计费（巡检缺口 3 已由 `tide-drive.mjs:584-612` 按可合数计费修掉）。
- 不改 `tide inspect` 越限探测（巡检缺口 6，另行立项）。

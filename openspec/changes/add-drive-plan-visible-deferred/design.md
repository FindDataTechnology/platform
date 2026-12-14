# Design: add-drive-plan-visible-deferred

## Context

`tide drive` 的读面由两段拼成：`planRound`（纯函数，产出 `launch`/`skip`）与 `main()`（容量与 slice）。巡检缺口 1 是容量段把候选切掉后无人记账；缺口 2 是 ci-only 过滤发生在更早的 `main()` 循环里，`planRound` 只看到一张空卡列表，只能落兜底理由。

## Goals

- 每个进入本轮候选集的 change 至少出现在 `planned` / `deferred` / `skipped` 三者之一，不允许静默消失。
- 「等 CI」与「只剩 merge」在 skip 理由上可区分。
- 不改变派发行为与台账写入；`planRound` 保持纯函数（无 IO、无时钟）。

## Decisions

1. **deferred 在 `main()` 计算，不进 `planRound`**：free/limit 是调度容量，属于 `main()` 的环境输入；`planRound` 的契约仍是「看 changes 出 launch/skip」。
2. **reason 二值且可判**：`filtered.length > free` → `no free slot`（槽不够，优先）；否则 `round limit`（槽够但 `--limit` 截断）。两者同时成立时 slot 理由优先，因为限制来自容量而非本轮的 `--limit`。
3. **ci-only 汇总挂在 change 上**：过滤 ci-only 卡时写 `c.ciOnly = {count, oldestGateAt}`，`planRound` 只读；卡片过滤语义不变（ci-only 卡仍不进 pool）。
4. **理由格式单一来源**：`ciOnlySkipReason` 是本仓唯一格式器；`add-ci-only-aging` 落地时在分类结果上追加 stale 标记，不改前缀 `ci-only pending (`，避免两个 change 各写一套理由。
5. **顺序稳定**：deferred 沿用 dispatchable 既有排序（MODE_RANK → pending 数 → changeId），不重新排序。
6. **JSON 兼容**：`deferred` 总是输出数组（空轮也输出 `[]`）；只增键、不改既有键。

## Contract

```json
{
  "free": 0,
  "planned": [],
  "deferred": [
    { "changeId": "add-harness-tiering", "mode": "pool", "reason": "no free slot" }
  ],
  "skipped": [
    { "changeId": "tide-optimization-carrier", "reason": "in flight (runner alive or card running)" }
  ]
}
```

## Functions

### `computeDeferred({ filtered, free, limit })`

- `filtered`：已按调度顺序排好的可派发候选（in-flight 已剔除）。
- `kept = Math.max(0, Math.min(limit, free))`；返回 `filtered.slice(kept)` 的映射 `{changeId, mode, reason}`。
- `reason = filtered.length > free ? "no free slot" : "round limit"`。
- 纯函数，不 mutate 入参；`free/limit` 非有限数时按 0 处理（fail-closed 到「全部 deferred」，读面宁可多报）。

### `ciOnlySkipReason(ciOnly, now)`

- `ciOnly = { count, oldestGateAt }`；`count <= 0` 或缺失 → `null`（调用方回退既有 merge 兜底理由）。
- 否则返回 `ci-only pending (${count} card(s), oldest ${hours}h)`，`hours = (now - oldestGateAt) / 3600000` 保留 1 位小数。
- `now` 显式传入，便于单测；`planRound` 侧只用已经算好的 `c.ciOnly`，不读时钟。

## Integration Points

- `scripts/tide-drive.mjs:487-488`：ci-only 过滤分支记录 `c.ciOnly`（count 与最老 `gate.at`）。
- `scripts/tide-drive.mjs:631`：`planned` 之后生成 `deferred`；`asJson` 输出与人读输出同步。
- `scripts/tide-drive.mjs:349`：`skip.push` 前先试 `ciOnlySkipReason(c.ciOnly, now)`。
- `scripts/tide-drive.mjs:145-159`：`latestGateOf` 现返回 `{verdict, missing}`，**无 `at`**。
  故 `oldestGateAt` 在本 change 落地时恒为 undefined，`ciOnlySkipReason` 走退化形态
  `ci-only pending (N card(s))`；补 `at` 由 `add-ci-only-aging` 负责，本 change 不改该函数
  （避免两个 change 撞同一个函数体）。

## Risks

- `free=0` 时 deferred 可能几十条——这是真实形状，不截断（巡检要全量）。
- 老测试若断言 JSON 键集合完全相等会红；更新 `scripts/test-tide-drive.mjs` 的键集合断言即可，读面契约只增不改。
- `oldestGateAt` 缺失的 ci-only 卡（无 gate 事件）不参与 oldest 计算，但 count 仍计入；理由退化为 `ci-only pending (N card(s))`。

## Migration

无存量数据迁移；纯读面字段。

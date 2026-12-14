# Design

## Context

实测（2026-11-24，cell `1da519d4c1c0bf89`，78 支舰队中 77 支归本 owner）：

```
fleet-decision lane: 522 items → waiting 14 / inflight 1 / context 507
响应体 649 KB（仅这一个 lane）
库里真实 state: expired 492 / delivered 14 / open 15 / rejected 1
```

前端（`web/src/pages/InboxPage.tsx`）只有 `type Segment = "waiting" | "inflight"` —— **没有 context 页签**，507 条从未被渲染。小程序与原生共用 `itemsInBucket(payload, segment)`，同样只有这两个段。

读面本身是对的（`readFleetDecisions` 把 expired 派生出来并分进 context），错的是**没有上界**。

## Goals / Non-Goals

**Goals**
- 单次读取的 context 桶有界，且省略如实可见。
- 「等你」与「在途」的条目与计数完全不变（14 / 1，与角标一致）。
- 重开入口不变：仍是舰队车道的 `POST …/decisions/:id/reopen`，只接受真实 `state='expired'`。

**Non-Goals**
- 不加新页签、不加新读面、不加分页 API。前端不渲染 context，为其建分页是给无人读的数据加接口。
- 不动 `fleets-db.js::listDecisions` 的「全取」语义 —— 它被舰队列队视图等调用方依赖。
- 不改过期清扫：`expireOpenDecisions` 已在工作（库里 492 条真实 expired 即证据）。

## Decisions

### D1 上界加在 READ 面，不在数据层

`readFleetDecisions` 已经是唯一的聚合点，且它知道每支舰队的 `expiryHours`。把上界放在这里，`listDecisions` 的契约不动，其他调用方零风险。

**备选**：给 `listDecisions` 加 `limit` —— 否。它是「取这支舰队的这些决策」的原语，加 limit 会让舰队列队视图静默截断。

### D2 上界按「每舰队」而非「全局」

一支有 100 条历史的舰队不该挤掉另一支有 3 条的。按舰队各自取最近 N 条，多舰队时总量是 `N × 舰队数`（本例 20 × 77 = 最坏 1540，但仍远小于无界增长）。

**权衡**：舰队多时总量仍可能不小。但 context 不渲染，成本只是传输；真正的风险是**单调增长无上界**，按舰队封顶即消除。

### D3 省略必须可见

返回结构加 `omitted`：本次因上界省略了多少条历史。理由与整个 owner-inbox 的纪律一致——「读不到」与「没有」不能同形。没有它，调用方无法区分「这支舰队只有 5 条历史」与「有 500 条但我只给了 5 条」。

### D4 上界取 20

依据：`expired` 条目里真正会被重开的是少数（重开是人工动作），20 条足够覆盖「最近想撤销的决定」。这是一个**可调常量**，不写进 spec（spec 只说「有上界且省略可见」），便于按实际使用调整。

## Risks / Trade-offs

- **[重开入口可发现性下降]** 超过 20 条的旧 expired 条目在待办页里看不到了。Mitigation：`omitted` 计数可见；且舰队自己的队列视图（`/api/fleets` 总览）仍可全量读到这些条目的重开按钮。**这是有意的**：待办是「今天要做什么」，不是「历史档案浏览器」。
- **[多舰队总量]** 77 支舰队 × 20 = 最坏 1540 条。本例实际 507 条会被压到约 300（多数舰队历史不到 20 条）。传输成本下降但不为零。
- **[上界可能挡住某支舰队的全部历史]** 若某舰队有 300 条 expired 且用户想找第 250 条重开，待办页看不到。Mitigation 同上：走舰队视图。

## Migration Plan

纯读面改动，无迁移、无回滚风险。回滚 = 把 `context` 上界常量设为 `Infinity`。

## Open Questions

- 20 这个数需要在真实使用中调整：如果「重开」动作频繁命中被截断的条目，应上调或改为按时间窗（最近 7 天）而非条数。

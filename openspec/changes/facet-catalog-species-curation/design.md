# Design

## Context

见 proposal「Why」。实测约束（2026-11-22，生产端点逐个核对）：

- 目录六个物种的数据来自五个端点，形状各异。
- `data-anchor`：461 indicator + 22 source。indicator 是 `SPY_ma5` 这类单条指标，annotation 的
  `human.zh.name` / `summary` / `whenToUse` **三处相同**（等于没有注释）。
- `facade`：62 条，其中 undeployed 35。`deployment.packId` 只有 2/62 能 join 回市场里的 pack。
- 物种名在三处不一致：locale tab 用「AI 分身 / 官方数据锚」，facet-platform spec 正文用
  「分身 · 数据锚」，intro 的物种说明里 `data-anchor` 是 `null`。

## Goals / Non-Goals

**Goals**

- 访客在目录页能读懂每个物种是什么，不需要猜。
- 数据锚列出「寻数有什么数据」，而不是「数据库里有哪些行」。
- pack 与 facade 的关系被一句话讲明，不再是「这俩是不是重复」的悬案。

**Non-Goals**

- 不改任何端点的返回（分层是呈现，不是裁剪）。
- 不合并物种（spec 要求 undeployed 必须出现；且两集合 62 条里只 2 条有对应 pack）。
- 不隐藏 undeployed（既有 spec 明确要求它出现）。
- 不重做目录页的信息架构（页签结构保留）。

## Decisions

### D1 数据锚默认列 source，indicator 折叠并可展开

**决定**：`data-anchor` 页签默认渲染 `kind === "source"` 的条目；`indicator` 折在「另有 N 个指标」后面，点开展开。端点返回不变。

**为什么**：461 个 `SPY_ma5` 对逛素材广场的人零价值——没人来找「SPY 的 5 日均线」。而 22 个 source（国家统计局、世界银行、财政部）恰恰是「寻数有什么数据」最有力的回答。这不是裁剪数据，是**按浏览价值分层**。

**被否**：把 indicator 从端点里去掉。它们是指标定义挂靠的落点，机器面要读。

### D2 undeployed 保留 + 卡片显式标注「未上线」

**决定**：不隐藏 undeployed 的 facade，但在卡片上打一个可读标签。

**为什么**：`supply-catalog` 既有要求写明「registered-but-undeployed agents SHALL appear」。隐藏它是违约。但让它和 serving 长得一样，用户点进去发现聊不了，比看不到更糟。

### D3 不合并 pack 与 facade，改为讲明关系

**决定**：保留两个页签，在 facade 物种旁加一句话：「已在运行的智能体；其中一部分由市场里的智能体包部署而来」。

**为什么**：我最初倾向合并成「一个物种、两种状态徽标」，但数据否了它——只有 2/62 能 join 回 pack。合并会让 60 个孤儿分身挂在不存在的商品下，造出假关系。它们是**不同集合**，且 facade 带 runtime state（serving/idle/undeployed/paused），pack 没有。

### D4 物种名统一

**决定**：tab、物种说明、intro 三处用同一组词。当前 locale 是「AI 分身 / 官方数据锚」，spec 正文是「分身 / 数据锚」——以 locale 为准（用户可见的），spec 正文在 sync 时对齐。

## Risks / Trade-offs

- **折叠让目录「看起来变少」**：461 → 0（默认视图）。→ 折叠区明确写出总数，且 `/api/data-anchors-catalog` 与机器面（`/catalog.json`、`/llms.txt`）不变。
- **「未上线」标签可能被读成「坏的」**：→ 文案写成中性的「未上线」，不是「故障」。
- **只是一句话解释关系，可能仍不够**：→ 若之后仍有人问同样的问题，说明需要的是「pack 详情页里显示它的已部署实例」，那是另一个变更。

## Migration Plan

纯前端 + 文案。无数据变更、无 schema 变更。回滚 = 回镜像。

## Open Questions

- `indicator` 的 annotation 三处相同（name/summary/whenToUse 一模一样），是上游 DAAS 导出的退化。本变不改上游；若要治，得在 DAAS 侧补真实注释——记为已知缺口，不放进本变更范围。

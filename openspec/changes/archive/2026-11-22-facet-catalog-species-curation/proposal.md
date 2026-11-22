# Proposal

## Why

用户问了两件事（2026-11-22）：素材目录里的「AI 分身」是不是和「智能体市场」重复了；以及「官方数据锚」到底是什么意思。

**实测数据**（生产 `facet.finddatatech.cloud`，逐个端点核对）：

```
市场 pack          50 条
目录 facade        62 条   其中 undeployed 35 / idle 15 / serving 11 / paused 1
facade -> pack 能 join 回市场的   2 / 62
数据锚 indicator   461 条   SPY_ma5 / pct_* / sma12_* 这类单条指标
数据锚 source       22 条   CKAN / 国家统计局 / 世界银行 / 财政部
data-anchor 的物种说明             null
anchor 的 annotation             human.zh.name == summary == whenToUse（等于没注释）
```

三个真问题：

1. **「官方数据锚」没有一句话解释自己**。`catalog.species.data-anchor` 在五语 locale 里都是 `null`——访客在目录页看到这四个字，没有任何线索。
2. **目录把「数据库里的一行」摊给了访客**。461 个 `SPY_ma5` 对逛素材广场的人零价值；真正回答「寻数有什么数据」的是那 22 个 source。
3. **「AI 分身」和「智能体包」的关系没被讲出来**。它们是同一个东西的两个阶段（可装 → 已在跑），但目录并排六个页签、谁也不说这层关系，用户自然会问「这不是重复吗」。

## What Changes

- **补 `data-anchor` 的物种说明**（五语），让它在目录页能回答「我是什么」。
- **数据锚按 `kind` 分层呈现**：目录页默认只列 `source`（22 条，有浏览价值）；`indicator`（461 条）收进「查看全部指标」，它们是给机器挂靠的落点，不是逛点。**不删数据**——`/api/data-anchors-catalog` 的返回保持完整。
- **在目录页讲清 facade 与 pack 的关系**：一行说明（「已在运行的智能体；其中一部分由市场里的智能体包部署而来」），并让 `undeployed` 的条目在卡片上如实标注「未上线」而不是看起来和 serving 一样。
- **不合并物种、不隐藏 undeployed**：`supply-catalog` 既有要求写明「未部署的 agent SHALL 以 undeployed facade 出现」，隐藏它是违约。合并也会造出假关系——62 条里只有 2 条能 join 回 pack。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `supply-catalog`: 数据锚物种的**呈现分层**（目录默认列 source、indicator 折叠）与 `undeployed` facade 的**可见标注**要求；物种说明文案必须存在（不得为 null）。
- `facet-platform`: 目录页的物种呈现规则补一条——每个物种在目录页 MUST 有一句可读的物种说明；物种之间若存在阶段性关系（如 pack → facade），目录页 SHALL 用一句话讲明，不得让访客自行推断是否重复。

## Impact

- **前端**：`facet/web/src/CatalogView.tsx`（数据锚分层、facade 说明行与未上线标注）、`facet/web/src/catalog-model.ts`（卡片徽标）。
- **文案**：`web/src/locales/{zh-CN,en,es,fr,ja}/common.json` 的 `catalog.species.data-anchor`、`entryPlaza.materials.species.data-anchor`，以及新增的关系说明与「未上线」标签。
- **后端**：零改动。`/api/data-anchors-catalog` 与 `/api/facades-catalog` 的返回保持不变——分层是呈现层的取舍，不是数据裁剪。
- **不受影响**：市场、详情页、机器面（`/catalog.json`、`/llms.txt` 仍含全部条目）。
- **风险**：折叠 461 条 indicator 会让目录「看起来变少了」。缓解：折叠区标明总数（「另有 461 个指标」），且机器面不变。
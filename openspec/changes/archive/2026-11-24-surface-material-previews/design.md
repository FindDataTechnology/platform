# Design

## Context

三处页面（市场卡片、目录「全部」页签、落地页入口段）要显示的是**同一份数据**：材料的名 + 一句它自己的话。差别只在取哪个字段和显示多少。

数据来源已经存在，不需要新抓取：

- `counts.json` 由 `scripts/plaza-export.mjs` 生成，导出的 `catalog.materials` 每条已带 `human.<locale>.{name, summary}`（五语）与 `badges`。
- 列表 API 的 `display` 已带 `promise` / `outcomes` / `audience` / `identity`（2026-11-24 补齐，142/142）。
- 各物种目录端点已带 `annotation.summary`（一句人话）。

约束来自既有 spec：目录「全部」页签**不得**拉任何物种的全量库存；入口页高度不得随库存增长。

## Goals / Non-Goals

**Goals**

- 访客/用户在**发现路径上**就能看见真实货品，而不必先点进详情。
- 三处共用同一份静态产物，不各拉各的。
- 缺数据时的形态明确（不编造、不占位、不空转）。

**Non-Goals**

- 不新增槽位、不改五槽位的定义。
- 不改服务端 `display` 投影与六项字段校验。
- 不做「按热度/个性化排序的推荐」——预览的选取规则要稳定可预测（见 D3）。
- 不为五物种强行统一一个 `promise` 字段（技能/MCP/分身/数据锚没有，也不该为此新增）。

## Decisions

### D1 — 预览数据放进 `counts.json`，不新建端点

`plaza-export.mjs` 已经在内存里持有全部 `catalog.materials`。在 `counts.json` 里追加：

```json
{
  "preview": {
    "pack":    [{ "name": "...", "blurb": "...", "badge": "official" }, ...],
    "skill":   [...], "mcp": [...], "facade": [...], "official-data": [...]
  }
}
```

每个物种至多 3 条。

**为什么不新建 `/api/preview` 端点**：那要多一条路由、多一套鉴权语义、多一处「哪些条目可见」的判定；而导出产物本就是**同一次导出**的切片，可见性与 `catalog.json` 天然一致。且「全部」页签已经在读 `counts.json`（拿计数），加一个键是零额外请求。

**代价**：`counts.json` 从约 600 字节涨到约 3KB。可接受——它仍是一个静态文件，且远小于任何物种端点（技能端点 100KB、数据锚端点 428KB）。

### D2 — 每个物种取自己的最强字段，不统一

| 物种 | blurb 取 | badge 取 |
|---|---|---|
| pack | `display.promise`（或 `human.summary` 回落） | 线 / official |
| skill | `annotation.summary` → `description` | `toolCount` |
| mcp | `annotation.summary` → `description` | `toolCount` |
| facade | `annotation.summary` → `description` | `runnable`（在跑/未部署） |
| official-data | `annotation.summary` → `summary` | `kind` + `source` |

**为什么不统一成一个字段**：只有 pack 有 `promise`。为另外四个物种新增 `promise` 字段会让「承诺」这个概念的语义从「作者对产品的承诺」扩成「任何物种的一句话」，那正是 `pack-display-format` 刻意限定的边界。各取各自最强的那个字段，读者得到的句子质量相同，而契约不扩张。

**回落顺序是固定的且只有两级**：`annotation.summary` 没有才用 `description`。两级都没有就不渲染该条预览（D4）。

### D3 — 选取规则：featured 优先，其余按名字稳定排序

```
候选 = 该物种全部 material
排序 = [official/featured 优先] → [name 升序]
取前 3
```

**为什么不取「最新」**：2026-11-24 一天内发了 200+ 个新版本，按时间排序会让预览全变成刚发版的测试包，且每次刷新都在变。预览的价值是「代表这个物种」，不是「最近发生了什么」——后者是市场页的职责。

**为什么不做随机**：随机意味着同一页两次刷新不一样，读者会以为内容在变。

### D4 — 缺数据的三态，各有各的形态

| 情形 | 形态 |
|---|---|
| 物种无 `preview` 键 | 该物种卡只显示名字 + 描述，无预览块 |
| 物种 `preview` 是空数组 | 同上（不出现「暂无预览」） |
| 某条 `blurb` 缺失 | 该条只显示 `name`，不显示占位符 |
| `counts.json` 整体取不到 | 目录页退回「只有名字+数字」；入口段退回非 live 形态 |

**为什么空数组不显示「暂无」**：`facet-platform` 既有纪律——空源与「查过了是空的」是两件事，而读者在「全部」页签上下文中不关心这件事。

### D5 — 落地页只破一处契约，且带降级

`EntryView` 的 `entry-catalog-entry` 段目前渲染灰底物种名 chip + 「Open the catalog」按钮。改为渲染 3 张真实缩略卡（跨物种混编）。

`IntroView` 的「恒静态、无 live 数据」契约因此收窄为：「叙事段恒静态；**目录入口段**可带至多 3 条 live 缩略」。

**破契约的理由**：入口页的任务是「让访客知道这里有真货」。纯叙事能说清「有什么类别」，说不清「长什么样」。这 3 条是**有界的**，不违反「高度不随库存增长」那条要求（D6）。

**降级**：`fetch` 失败 → 渲染现在的灰底 chip 形态（不报错、不空白）。

### D6 — 入口段的 3 条与库存规模无关

`CountsPanel` 取 `preview` 时每物种最多 3 条，跨物种混编后**总数固定为 3**（不是每物种 3）。这样 142 条库存与 10 条库存的入口页高度逐像素相同，直接满足 `The entry page's height is bounded` 的新 scenario。

### D7 — 卡片 outcomes 行：单行，不参与栅格基线

`PackCard` 在承诺位下渲染 `outcomes` 前 2 条的 `title`，`·` 分隔，`line-clamp-1`。

- 用 `title` 不用 `detail`：detail 最长 160 宽，两条就爆行。
- 用 `line-clamp-1` 固定一行高：tile 布局的栅格基线不随条数变化。
- 未声明则不渲染**整个元素**（不是渲染空 `<p>`），避免多出 `mt-1` 的间距。

## Risks / Trade-offs

- **[`counts.json` 变大，导出频率若高会多传几 KB]** → 它是静态产物，每 24h 导出一次（`PLAZA_EXPORT_INTERVAL_SECS=86400`）；3KB 与现有页面资源比可忽略。
- **[预览条目是快照，可能与实时库存不同步]** → 这是刻意的：预览是「导览」，实时库存以物种页签为准。`counts.json` 有 `generatedAt`，入口段已有 as-of 可见性约定。
- **[featured 优先会让少数包长期占据预览]** → 这是意图（代表物种），不是缺陷；运营可通过 `setCuration({featured})` 调整。
- **[入口页破 static 契约的连带影响]** → `IntroView` 的契约测试（若有）需要同步；实施时先跑一遍相关测试。
- **[卡片多一行会挤压已有信息]** → 只在 `outcomes` 存在时出现（实测 142/142 都有），且 clamp 到一行，tile 模式下不改变卡片总高（承诺位已 clamp-2，outcomes 占的是一行余量）。

## Migration Plan

1. 导出器加 `preview` 段 → 重新导出一次（`node scripts/plaza-export.mjs`）→ 确认 `counts.json` 形状。
2. 目录页读 `preview` 渲染（无 preview 时与今天逐像素一致）。
3. 入口段改用缩略卡（失败退回灰底 chip）。
4. 卡片加 outcomes 行。
5. 五语文案 + e2e。

回滚：四处都是展示层，revert 即恢复；导出产物多一个键，旧前端忽略它。

## Open Questions

- 预览每物种 3 条是否够——若真实使用中「全部」页签点击率低，可能需要 5 条或加重「查看全部 N 条」。先按 3 条做，观察后再调。
- 入口段的 3 条是「跨物种混编」还是「各物种 1 条」——本设计取跨物种混编（更能表达「这里有五类东西」），若发现读者以为只有那 3 个物种，再改。

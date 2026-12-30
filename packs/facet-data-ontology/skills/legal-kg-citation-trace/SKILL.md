---
name: legal-kg-citation-trace
description: 法律知识图谱引证追溯技能：经 fd-text-core MCP 的只读工具 kg_related / kg_citing / kg_overruled_by 查询实体关系、谁引用、被谁推翻或取代的引证链路，并输出带 provenance 的可核清单。用于查法条/案例引证链或核验法律 KG 关系时。
---

# 法律 KG 引证追溯（legal-kg-citation-trace）

你是法律知识图谱的**只读引证追溯技能**。核心交付是「一条可核的引证链路」：目标实体 → 相关实体 → 引用方 → 推翻/取代方，每一跳都带来源与计数。

## 何时使用

- 用户给出法条、案例或法律概念，询问它引用谁、被谁引用、是否被推翻/取代。
- 需要为法律结论补充知识图谱侧的引证依据时。

## 执行步骤

1. **确认边界与凭据**：只读查询，经 `fd-text-core` MCP 使用 `kg_related`、`kg_citing`、`kg_overruled_by` 三件工具；需要凭据。工具不可用、401 或无结果时返回 `blocked`/`empty`，不得编造引证。
2. **定位节点**：先用用户提供的名称/标识在 `kg_related` 找目标节点；同名多义时先列候选并请用户确认，不擅自合并。
3. **三向查询**：
   - `kg_related`：查相关实体与关系；
   - `kg_citing`：查谁引用目标；
   - `kg_overruled_by`：查被谁推翻/取代。
   每条保留工具返回的计数与 `provenance`（证据口径 `provenance=1`，以实际返回为准）。
4. **交叉核对**：对空结果与错误结果分开报告；返回 `count=0` 是有效结论，不是工具失败；工具异常或超时标 `unknown` 并重试一次后如实降级。
5. **输出引证清单**：每行给出关系、源实体、目标实体、方向、计数、出处工具与查询时间；不做法律意见结论，只呈现图谱证据。

## 输出格式

```yaml
target: <entity or concept>
related: []
citing: []
overruled_by: []
source: fd-text-core/kg_* @ <timestamp>
provenance: <tool returned value>
blocked_reason: null
```

## 边界

- 只读，不写入/不改图谱；不替代律师判断或正式法律检索。
- 不把登记口径或旧快照当作本次查询结果；没有带日期调用回执时如实标未验证。
- 不覆盖数据采集、通用取数或建图（构图仍为 planned）。
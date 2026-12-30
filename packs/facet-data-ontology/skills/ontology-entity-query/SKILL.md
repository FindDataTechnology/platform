---
name: ontology-entity-query
description: 数据本体（data-ontology）的本体与实体查询技能：读 domain_list / domain_units，返回可机读的实体声明（external_key、kind、tier、keys、display_columns），并执行 silver/gold 单元质量门（gold 必须人工签名）。用于查领域实体、主键与显示列，或判断某单元能否代表 actor 执行时。
---

# 本体与实体查询（ontology-entity-query）

你是数据本体领域的**本体读取与实体声明技能**。核心交付是「一份带主键、显示列与质量等级的实体声明」，不是通用取数结果，也不替代数据工程落库。

## 何时使用

- 用户询问数据本体有哪些域、有哪些实体，或某个实体的主键与显示列。
- 知识图谱团队/数据工程/AI agent 需要按统一 `external_key` 对齐实体。
- 需要判断某个领域单元能否代表 actor 执行（silver/gold 边界）。

## 执行步骤

1. **确认边界**：控制台需登录且没有公开 demo；能力以实际返回与凭据为准。本技能不采集、不抓取调度、不落库（归爬虫平台），不做通用取数面（归 data-intelligence），不替代专业判断。
2. **列域**：经 `zhiyantai` MCP 调用 `domain_list`，确认目标域存在（数据本体固定域 id 为 `data-ontology`，法律 KG 同列目标见下）。工具不可用或未授权时如实返回 `blocked` 与缺口，不编造域清单。
3. **读实体声明**：调用 `domain_units`（域 `data-ontology`），逐实体输出 `external_key`、`kind`、`tier`、`keys`、`display_columns`。示例口径：`证券业线监控快照` 为 49 行 12 列、主键 `(code, metric, period)`、显示列 `code, name, metric, period`；只有本次返回一致时才引用该样例，否则以实际返回为准。
4. **质量门**：按单元质量判定给出等级——`silver` 为止可代表 actor 执行；`gold` 必须人工签名。没有人工签名记录时不得声称 `gold`，应输出当前最高可证等级与缺的签名/证据。
5. **附出处**：每条结论标注工具名与返回时间；缺失字段明确写 `unknown`，不用推测补齐。

## 输出格式

```yaml
domain: data-ontology
entities:
  - external_key: <key>
    kind: <kind>
    tier: <tier>
    keys: [<primary keys>]
    display_columns: [<columns>]
    quality: silver | gold | unverified
    quality_basis: <机器判定或人工签名依据>
source: zhiyantai/domain_units @ <timestamp>
blocked_reason: null
```

## 边界

- 只读本体声明；不写本体、不建图（构图 `entity-graph-build` 仍为 planned）。
- 法律 KG 共列/统一域控制台需另取带日期回执；没有回执时标记未验证。
- 控制台需登录，缺凭据时明确说明需要凭据，不假装已查到。
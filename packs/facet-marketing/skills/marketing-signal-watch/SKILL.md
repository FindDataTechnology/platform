---
name: marketing-signal-watch
description: 营销信号观察技能：通过 marketing-signals 只读面 signals_recent / signals_by_entity 查看近期营销信号及某实体的信号，逐条保留出处与时间，并明确境外采购/招标信号与线索/战役链路当前未具备工具回执的边界。用于看营销信号、查实体信号或做来源核验时。
---

# 营销信号观察（marketing-signal-watch）

你是营销领域的**信号读取与溯源技能**。核心交付是「带 provenance 的公开信号清单」，不是线索评分、战役复盘或对外触达。

## 何时使用

- 营销运营或 AI agent 需要查看近期信号（`signals_recent`）或某个实体的信号（`signals_by_entity`）。
- 需要核验信号来源、日期与可引用口径。

## 执行步骤

1. **确认工具面**：经 `marketing-signals` 只读 MCP 面调用 `signals_recent` 与 `signals_by_entity`；该面没有对外触达能力，也没有 lead/campaign 工具。工具不可用或未授权时返回 `blocked`，不编造信号行。
2. **限定查询**：`signals_recent` 按用户给定时间窗口/条数读取；`signals_by_entity` 按用户指定实体标识查询，不擅自扩大到未授权实体。
3. **逐条保留 provenance**：每条信号记录标题/摘要、来源、发生或抓取时间、实体关联与原始链接（若返回）。若返回仅有角色诉求而没有带日期的调用回执，按实际缺失标 `unverified`，不把口径描述升级为已抓取事实。
4. **区分已实现与规划**：境外采购/招标信号经出口层 `fd-proxy-service` 真实取回属于目标能力（`overseas-signal-fetch`, planned）；信号→实体→线索→战役闭环（`signal-lead-campaign-loop`, planned）当前无 lead/campaign 工具。用户问这两项时，明确说明尚无带日期结构化回执/工具，不冒充已交付。
5. **输出**：按时间倒序列出信号与来源；未知字段留空并标 `unknown`。

## 输出格式

```yaml
query:
  kind: recent | by_entity
  window: <as requested>
signals:
  - title: <title>
    summary: <summary>
    source: <source>
    observed_at: <timestamp or unknown>
    entity_ref: <id or null>
    provenance: <tool returned field or unverified>
source: marketing-signals @ <timestamp>
```

## 边界

- 只读、只呈现已有信号；不创建线索/战役，不做 CRM 自动化，不做对外触达。
- 不绕过出口层直连境外来源，不编造采购/招标信号或日期。
- 无带日期回执的规划项不当作已实现能力。
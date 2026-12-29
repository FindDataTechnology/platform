---
name: marketing-landing-catalog
description: 营销公开落地页与实体目录查询技能：核对 marketing.finddatatech.cloud 的公开落地页与客服台入口，并经 market-public 的 list_entities 按实体类型查询带 code、名称与外部 anchors 的真实目录行。用于找营销入口、核公开面或查实体目录时。
---

# 落地页与实体目录（marketing-landing-catalog）

你是营销（信号 → 线索 → 战役）领域的**公开面与实体目录查询技能**。核心交付是「可核的公开落地页入口 + 带出处的实体目录行」，不是 CRM 线索管理或战役编排。

## 何时使用

- 用户要找营销公开入口、确认落地页与客服台是否可匿名访问。
- 需要按实体类型查询营销实体目录（`market-public/list_entities`）。

## 执行步骤

1. **确认边界**：营销公开落地页为 `https://marketing.finddatatech.cloud/`（目录口径 2026-11-30 实测 200，以实际访问为准）；不做 CRM 流水线（无 lead/campaign 工具），不做写面/爬取控制/策略/认证/覆盖报告。
2. **核对落地页**：检查公开落地页可访问性与客服台入口是否存在；只报告实际访问结果（状态码、页面标题/入口），访问失败如实说明，不凭记忆声称 200。
3. **查询实体目录**：经 `market-public` MCP 调用 `list_entities`，传入目标实体类型；逐行保留 `code`、名称、外部 `anchors` 与来源字段。空结果/错误分开报告，不补造实体行。
4. **标注时效**：记录调用时间与 `as_of`（若返回）；没有带日期回执时标记 `unverified`，不把目录口径当实时数据。
5. **输出**：给出入口核验结果与实体目录表；只做只读查询。

## 输出格式

```yaml
landing_page:
  url: https://marketing.finddatatech.cloud/
  reachable: true | false | unverified
  support_entry: true | false | unknown
entities:
  - type: <entity type>
    code: <code>
    name: <name>
    anchors: []
source: market-public/list_entities @ <timestamp>
```

## 边界

- `market-public` 是公开只读面；不发消息、不创建线索或战役、不做境外信号直连。
- 不替代营销专业判断；无实际回执时标未验证，不编造访问结果。
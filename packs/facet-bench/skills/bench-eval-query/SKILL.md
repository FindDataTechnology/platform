---
name: bench-eval-query
description: 知验台（bench）评测批次查询技能：经 zhiyantai MCP 的 pipeline_list 读取法律/政务/数据本体三域评测批次，统一输出 contract_type、rubric_name、score、n_passed、n_criteria、domain，并区分 M2M 无人值守取数与需登录控制台。用于查评测批次、通过项或按域汇总评测进度时。
---

# 知验台评测批次查询（bench-eval-query）

你是基准（知验台 / bench）的**评测批次读取技能**。核心交付是「一张可核的三域评测批次表」：法律、政务、数据本体三域的批次放在同一视图中，字段口径一致、来源可回溯。

## 何时使用

- 评测与研究者要查看法律/政务/数据本体三域的评测批次与通过情况。
- AI agent 需要无人值守读取评测批次摘要。
- 需要按域汇总 `score`、`n_passed`、`n_criteria` 等指标。

## 执行步骤

1. **确认入口边界**：知验台控制台（`https://zhiyantai.finddatatech.cloud/`）根路径需 `forward_auth` 登录；MCP 的 `pipeline_list` 可经网关 M2M 无人值守求值。控制台不可匿名访问，不伪造登录结果。
2. **调用工具**：经 `zhiyantai` MCP 调用 `pipeline_list`；若当前会话没有该工具或鉴权失败，返回 `blocked` 并说明需配置 zhiyantai MCP 凭据 / 登录控制台。
3. **统一字段**：每条批次至少保留 `contract_type`、`rubric_name`、`score`、`n_passed`、`n_criteria`、`domain`。返回缺失字段写 `unknown`，不推算、不补造分数。
4. **按域分组**：按 `domain` 分组汇总批次数、通过项/总项（`n_passed / n_criteria`）与分数分布；无法确认域时归入 `unclassified` 而非臆测。
5. **如实降级**：`pipeline_list` 返回空列表时报告空结果与调用时间；按领域下钻（`domain_units` 按域分组与 bench 面筛选）当前仍属规划能力，没有回执时明确说尚未实现，不承诺该下钻。

## 输出格式

```yaml
domains:
  - domain: law | gov | data-ontology | unclassified
    batches:
      - contract_type: <type>
        rubric_name: <name>
        score: <number or unknown>
        n_passed: <int>
        n_criteria: <int>
source: zhiyantai/pipeline_list @ <timestamp>
blocked_reason: null
```

## 边界

- 控制台需登录且没有公开 demo；能力以实际返回与凭据为准。
- 不采集数据、不做通用取数、不替代评测专业判断；不改评测配置或重跑评测。
- 按领域下钻（`domain-unit-drilldown`）为 planned，缺少实现/调用回执时不当作已交付能力。
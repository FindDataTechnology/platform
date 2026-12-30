---
domain: serious-text
generated-by: domain-pattern-gap-patrol
change-id: domain-pattern-gates-serious-text
---

# 领域范式验收缺口：serious-text（retrieval-catalog@0.2.0）

确定性构造器（`scripts/domain-pattern.mjs gaps` / `collectDomainPatternGateGaps`）发现该领域有未过验收门：

- `empty-vs-error`（gap）无结果与数据源故障分别返回不同状态与文案：没有故事覆盖空结果与通道故障的区分

缺口必须用真实 ready 故事与带日期回执补齐，不得伪造 pass；若某项确不适用，在
`docs/domain-patterns/domain-pattern-map.yaml` 的 `serious-text` 条目登记带期限
`exemptions: [{item, reason, owner, expiresAt}]`，由校验门与 verify 检查。

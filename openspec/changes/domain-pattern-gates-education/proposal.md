---
domain: education
generated-by: domain-pattern-gap-patrol
change-id: domain-pattern-gates-education
---

# 领域范式验收缺口：education（retrieval-catalog@0.2.0）

确定性构造器（`scripts/domain-pattern.mjs gaps` / `collectDomainPatternGateGaps`）发现该领域有未过验收门：

- `empty-vs-error`（gap）无结果与数据源故障分别返回不同状态与文案：仅 draft 故事覆盖（us-edu-subscribe-watch），缺 ready/verified 回执

缺口必须用真实 ready 故事与带日期回执补齐，不得伪造 pass；若某项确不适用，在
`docs/domain-patterns/domain-pattern-map.yaml` 的 `education` 条目登记带期限
`exemptions: [{item, reason, owner, expiresAt}]`，由校验门与 verify 检查。

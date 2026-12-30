---
domain: law-workbench
generated-by: domain-pattern-gap-patrol
change-id: domain-pattern-gates-law-workbench
---

# 领域范式验收缺口：law-workbench（analysis-workbench@0.1.0）

确定性构造器（`scripts/domain-pattern.mjs gaps` / `collectDomainPatternGateGaps`）发现该领域有未过验收门：

- `calibration`（gap）基准/校准证据存在且与当前版本一致：缺基准/校准证据

缺口必须用真实 ready 故事与带日期回执补齐，不得伪造 pass；若某项确不适用，在
`docs/domain-patterns/domain-pattern-map.yaml` 的 `law-workbench` 条目登记带期限
`exemptions: [{item, reason, owner, expiresAt}]`，由校验门与 verify 检查。

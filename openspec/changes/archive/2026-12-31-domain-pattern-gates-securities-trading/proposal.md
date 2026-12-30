---
domain: securities-trading
generated-by: domain-pattern-gap-patrol
change-id: domain-pattern-gates-securities-trading
---

# 领域范式验收缺口：securities-trading（transaction-fulfillment@0.2.0）

确定性构造器（`scripts/domain-pattern.mjs gaps` / `collectDomainPatternGateGaps`）发现该领域有未过验收门：

- `state-machine-tests`（gap）状态机全迁移路径有测试，非法迁移被拒：缺状态机/合法迁移测试的 ready 故事
- `idempotency`（gap）重复提交/重复回调不产生重复扣减或重复状态：仅 draft 故事覆盖（us-sec-reset-idempotent），缺 ready/verified 回执
- `reconciliation`（gap）对账任务可跑并产出差异清单：仅 draft 故事覆盖（us-sec-portfolio-breakdown），缺 ready/verified 回执
- `after-sales-path`（gap）退款/售后主路径有端到端样例：仅 draft 故事覆盖（us-sec-order-history），缺 ready/verified 回执

缺口必须用真实 ready 故事与带日期回执补齐，不得伪造 pass；若某项确不适用，在
`docs/domain-patterns/domain-pattern-map.yaml` 的 `securities-trading` 条目登记带期限
`exemptions: [{item, reason, owner, expiresAt}]`，由校验门与 verify 检查。

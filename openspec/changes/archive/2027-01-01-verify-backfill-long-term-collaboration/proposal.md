---
stories:
  - us-collab-auto-projection
---

# verify-backfill-long-term-collaboration — 为 product-blueprints/long-term-collaboration.yaml 补齐验证绑定

## 为什么

历史审计显示该蓝图还有 未绑定验收场景缺口（当前已绑定 8 个场景）。这个工作包是 Tide 并行塑形批次中的一个切片，只补本蓝图，不改其他蓝图。

## 做什么

1. 在 `verification/bindings/long-term-collaboration.yaml` 新增至少 3 条真实验证绑定（schema: `tide-verification-bindings/1`），每条绑定指向仓内真实存在并通过运行的测试文件。
2. 不要修改 `verification/verification.yaml` 根清单；根清单由框架自动合并 `verification/bindings/*.yaml`。
3. 运行 `node scripts/tide-verification.mjs validate` 与本包 acceptance，确保已绑定场景从 8 增至至少 11。

## 不做什么

- 不修改 product-blueprints/*.yaml 或历史归档来伪造覆盖；
- 不为没有真实测试的场景写 mock 绑定冒充已覆盖；缺环境时标 BLOCKED 并写明原因。

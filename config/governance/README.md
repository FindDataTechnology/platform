# config/governance — Action Governance 配置

默认不包含任何生效绑定：未绑定模式时保持现有行为（RBAC 允许即执行）；内部测试/迭代默认全自动。

目录结构：

```
config/governance/
  README.md
  modes/<id>.yaml|json       # 自定义治理模式（schema: governance-mode/1）
  bindings.yaml|json         # scope -> 模式绑定（schema: governance-bindings/1）
  actions/<name>.yaml|json   # Ability 动作声明（schema: action-descriptor/1）
```

- 预置模式在 `lib/action-governance.js`：`autonomous` / `guarded` / `production-release-approval`（L5 预置）/ `manual-only`。
- 完整说明与 CLI 示例见 `docs/action-governance.md`。
- 校验：`facet governance validate --dir config/governance`。
- 环境变量：`FACET_GOVERNANCE_DIR` 指定配置目录；`FACET_GOVERNANCE_BINDINGS_FILE` 指定绑定文件。

示例绑定（生产发布审批；按需新建 `bindings.yaml`，不要默认启用）：

```yaml
schema: governance-bindings/1
bindings:
  - id: prod-release
    mode: production-release-approval
    matches:
      workspace: prod-*
      action: release.*
      ability: release
```

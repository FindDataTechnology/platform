---
name: facet-governance
description: 动作治理（Action Governance）：在 RBAC 之上管理动作权限、模式化流程与人工审批。写新 Ability / 新项目、接入发布/删除/变更等动作前先读；用 facet governance 评估动作、配置或绑定治理模式（autonomous/guarded/production-release-approval/manual-only 或自定义），用 facet attention 审批 action_approval，默认内部测试迭代全自动、生产发布按需绑定 L5 模式。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.14.0"
---

# 动作治理（facet-governance）

**范式**：动作是权限/审计的原子单位；Ability 暴露动作；RBAC 回答「谁能不能做」，动作治理回答「在 RBAC 允许之上还需要什么流程（检查/人工审批）」；审批复用统一 attention 队列。**未绑定模式 = 保持现状**，内部测试/迭代默认全自动；L5 生产发布只是 `production-release-approval` 预置模式，不是平台强加原则。

## 第 0 步：入口自检

先确认 CLI 与配置可用（只读）：`facet governance --help >/dev/null 2>&1 || which facet`；再 `facet governance modes` 与 `facet governance validate --dir config/governance`。CLI 不可用时退回 `npx --yes @finddatatechnology/facet governance ...`（降级见 facet-onboard）。

## 何时使用

- 新建 / 修改 Ability、为新项目设计动作接口：先声明动作，再在 mutating 动作入口接治理边界。
- 要给某类动作加「预检门禁」「人工审批」「只允许人执行」：绑定或自定义治理模式，不要硬编码进 Goal Loop / 业务流程。
- 收到待审批的 `action_approval` 项或需要请求人工批准某个动作时。

## 三层（不要混）

| 层 | 作用 | 位置 |
| --- | --- | --- |
| RBAC | 主体 × 动作 × 资源 → allow / deny（deny 优先，不缓存） | `lib/rbac-decision.js` |
| 动作治理 | RBAC 允许之上叠加 `require_checks` / `require_approval` / `deny`；不能放宽权限 | `lib/action-governance.js` |
| 审批 | `collab-attention` 队列 `action_approval`（人工、绑定摘要、过期、一次性消费） | `facet attention` / 网页审批队列 |

## CLI 速查

```bash
facet governance modes                 # 预置 + 自定义模式
facet governance actions               # Ability 动作目录（action-descriptor/1）
facet governance validate --dir config/governance

# 评估一个动作（不传 --rbac 按 fail-closed 处理）
facet governance decide \
  --action release.apply --resource service:facet@production \
  --ability release --modes production-release-approval --rbac allow \
  --params '{"service":"facet","sha":"abc123"}'

# require_approval 时生成审批项（kind=action_approval）
facet governance request-approval \
  --action release.apply --resource service:facet@production \
  --ability release --modes production-release-approval --rbac allow \
  --params '{"service":"facet","sha":"abc123"}' --actor agent:release-bot

# 人审批：只有真实人类主体可以批准（owner 快捷通道不适用）
facet attention list --kind action_approval --status pending
facet attention approve --id <itemId> --actor user:alice

# 带批准重新评估（params 必须一致，否则摘要不匹配）；执行后消费防重放
facet governance decide ... --approval-id <itemId>
facet governance consume-approval --id <itemId> --receipt <执行回执 id>
```

## Input

- **参数缺省**：`facet governance decide` 必须给 `--action` 与 `--resource`；`--modes` 省略时按 `config/governance/bindings.yaml` 的 context 匹配，没有绑定就是无模式（保持现状）；`--effect` 省略时默认 `reversible`（若动作目录有 `action-descriptor/1` 则先按目录推断）；`--params` 省略为 `null`，但请求审批与执行前评估必须使用同一份 params；`--rbac` 省略按 fail-closed 拒绝。
- **歧义 / 多个候选**：若同一动作/资源对应多个可能资源名、多个待批 `action_approval` 项或多个同名自定义模式，先 `facet governance modes` / `facet attention list --kind action_approval --status pending` 列出候选并询问用户澄清，不要猜。

## 预置模式

- `autonomous`：不追加限制（默认内部测试/迭代；RBAC 允许即执行）。
- `guarded`：可逆动作需要 `checks.preflight === true`；不可逆动作拒绝。
- `production-release-approval`：L5 预置；`release.apply` / `release.promote` 作用于 `*@production` / `production:*` 需人工审批（30 分钟有效、绑定 action/ability/resource/paramsDigest），不可逆动作拒绝。
- `manual-only`：可逆/不可逆变更动作拒绝（AI 只准备，人执行），只读允许。

客户可用 `config/governance/modes/*.yaml` 自定义模式（schema `governance-mode/1`），用 `config/governance/bindings.yaml`（schema `governance-bindings/1`）按 workspace / project / service / ability / action / effect / resource 绑定；不写绑定文件就不改变行为。完整格式与示例见仓库 `docs/action-governance.md`。

## Handle states

- **If `facet governance validate` 返回 `ok:false` 或 `GOVERNANCE_CONFIG_INVALID`：** fail-closed，先修 `config/governance/` 配置，重跑 `facet governance validate --dir config/governance`；不要绕过配置直接执行动作。
- **If 决策是 `require_checks`：** 先补齐 `missingChecks`（如 `checks.preflight`），带 `--checks '{"preflight":true}'` 重跑 `facet governance decide`。
- **If 决策是 `require_approval`：** `facet governance request-approval ...` 生成审批项，等人工 `facet attention approve --id <itemId> --actor user:<人>`；agent 批准会被拒后重新走人工。
- **If 返回 `approval_params_mismatch` / `approval_expired` / `approval_consumed`：** 重新核对 params 摘要或重新 `request-approval`，不要复用旧审批项；执行完用 `facet governance consume-approval --id <itemId> --receipt <回执>`。
- **If `facet governance decide` 报 `rbac_not_supplied` / `rbac_deny`：** 先走既有 RBAC 裁决并传 `--rbac allow` 或对象结果；deny 时停止，不要用治理模式放宽。

## 入口分型

- **模糊进入**：用户只说「这个动作能不能做 / 发布要不要人批 / 帮我按流程管一下」而未点名 action——先 `facet governance modes` + 对应动作目录，确定 action/resource/ability 后再 `facet governance decide`，缺关键参数时向用户澄清。
- **明确点名**：用户给出子命令（`facet governance decide/request-approval/consume-approval/validate`）或具体 itemId——直接执行对应命令，按 Output 回报决策/审批项/回执。

## 写 Ability / 新项目时必须做

1. **声明动作**：在 `config/governance/actions/` 声明 `action-descriptor/1`（action/ability/effect/title/resourceTypes）；`effect` 如实标 `read` / `reversible` / `irreversible`，不可逆动作不要标成 reversible。
2. **统一入口**：所有对外/mutating 动作经同一个边界调用 `evaluateActionGovernance({ action, ability, resource, effect, params, rbac, modes, checks, approvals, now })`；不要把治理逻辑散落或留旁路。
3. **RBAC 先行**：把 `rbacEvaluate` 的结果传入；RBAC deny 永远优先，不要用治理模式去放宽。
4. **按决策行动**：
   - `deny` → 停止并返回原因；
   - `require_checks` → 运行 `missingChecks` 对应检查，带 `checks` 重新评估；
   - `require_approval` → 用 `createActionApprovalItem` / `request-approval` 写入 attention，等人工批准后带 `approvals` 或 `--approval-id` 重算；
   - `allow` → 执行动作，成功后 `consumeActionApproval`（一次性、带执行回执）。
5. **默认自动**：内部/测试环境不要绑定审批模式；只有明确需要生产审批的环境/服务绑定 `production-release-approval` 或自定义模式。生产发布上线（L5）原则放在模式配置里，不写进 `goal-loop/1` 或业务内核。
6. **审批人**：`action_approval` 只允许 `human` 主体；权限走 `governance.approve` RBAC 动作（资源=被审批动作的 resource）；没有策略来源时退回 `collaborationOwners` 人工白名单（默认 `owner@local`）。agent 即使是被审批项 owner 也不能批准。

## Output

- 报告 `decision`（`allow/deny/require_checks/require_approval`）、命中的 `modeIds` / `bindingIds`、`rbac.reason`、以及需要的 `requirements.checks` / `requirements.approvals`；审批流程报告 `itemId`、状态与下一步命令。
- 失败时报告错误码（`GOVERNANCE_CONFIG_INVALID` / `approval_params_mismatch` / `rbac_deny` 等）与可重跑命令，不把失败报成成功；执行完成后必须提示报告 `consume-approval` 回执。

## Guardrails

- 动作治理只加约束，不放宽权限；未知模式/坏配置/缺 RBAC fail-closed；策略不缓存。
- 审批绑定 params 摘要：请求审批与执行前评估必须使用**同一份参数**；参数变了就重新审批。
- 批准是单次消费的：执行完必须 `consume`，重放会被拒绝。
- 不新建「发布智能体/模式」来持权；执行可在独立 ability/流程里，但裁决统一在动作治理边界。

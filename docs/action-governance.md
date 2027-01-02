# Action Governance（动作治理）

动作治理把「**动作权限管理 + 流程/模式规划 + 人工审批**」做成平台级机制能力，可被不同领域/任务复用。它不把 L5 生产发布原则硬编码进 Goal Loop；L5 只是 `production-release-approval` 这个可选治理模式。

## 1. 三层分工

| 层 | 回答的问题 | 实现 |
| --- | --- | --- |
| RBAC | 谁能不能做这个动作/资源？ | `lib/rbac-decision.js`（纯函数，`allow/deny`，deny 优先，不缓存） |
| 动作治理 | 在 RBAC 允许之上，这一步还需要什么流程？ | `lib/action-governance.js`（纯函数：`allow / deny / require_checks / require_approval`） |
| 审批 / 回执 | 人怎么批准、批准绑定什么、何时失效？ | `collab-attention/1` 通用队列的 `action_approval` 项 + `consumeActionApproval` 一次性消费 |

关键不变量：

- **动作**是权限/审计的原子单位；**Ability** 是动作的容器与实现边界；调用者是智能体 / 流程 / 人，不是模式或会话。
- RBAC deny 永远优先；治理模式只能**追加检查或人工审批**，不能授予或放宽权限。
- 未绑定任何模式 = 保持现状（RBAC 允许即允许）。内部测试/迭代默认全自动，不会被人工审批阻塞。
- 未知动作/坏模式/坏配置 **fail-closed**；策略每次现算、不缓存。
- 审批只接受**已认证的人**；`action_approval` 不走 item owner 快捷通道（发起方可能是 agent）。

## 2. 预置模式

| 模式 id | 行为 |
| --- | --- |
| `autonomous` | 不追加限制，RBAC 允许即执行（仅审计） |
| `guarded` | 可逆动作需 `checks.preflight === true`；不可逆动作 deny |
| `production-release-approval` | L5 生产发布预置模式：`release.apply` / `release.promote` 作用于 `*@production` / `production:*` 需人工审批；不可逆动作 deny；其余保持 RBAC |
| `manual-only` | 所有可逆/不可逆变更动作 deny（AI 只准备，人执行）；只读允许 |

客户/团队可以自定义模式并绑定到 scope（workspace / project / service / ability / action / effect / resource / subject）。

## 3. CLI 快速走通

```bash
# 1. 看模式与动作目录
facet governance modes
facet governance actions

# 2. 评估一个动作（未提供 --rbac 按 fail-closed 处理）
facet governance decide \
  --action release.apply \
  --resource service:facet@production \
  --ability release \
  --modes production-release-approval \
  --rbac allow \
  --params '{"service":"facet","sha":"abc123"}'
# -> decision=require_approval, paramsDigest=sha256:...

# 3. 生成审批请求（写入统一 attention 队列，kind=action_approval）
facet governance request-approval \
  --action release.apply \
  --resource service:facet@production \
  --ability release \
  --modes production-release-approval \
  --rbac allow \
  --params '{"service":"facet","sha":"abc123"}' \
  --actor agent:release-bot \
  --title "发布 facet"
# -> itemId=action_approval:...

# 4. 人查看并批准（人脸/邮箱/身份来自已认证主体；agent 会被拒）
facet attention list --kind action_approval --status pending
facet attention approve --id <itemId> --actor user:alice
# 网页入口：work-narratives.html 的审批队列同样列出 action_approval

# 5. 执行前带审批重新评估（必须传同一份 params；摘要不同会被拒）
facet governance decide \
  --action release.apply \
  --resource service:facet@production \
  --ability release \
  --modes production-release-approval \
  --rbac allow \
  --params '{"service":"facet","sha":"abc123"}' \
  --approval-id <itemId>
# -> decision=allow, reason=approval_satisfied

# 6. 动作执行完成后消费审批（一次性，防重放）
facet governance consume-approval --id <itemId> --receipt deploy-20270102-facet
```

审批有效期（默认 30 分钟）与绑定字段：`action / ability / resource / paramsDigest`；过期、参数变化、动作/资源变化、非人批准、已消费都会回到 `require_approval` 并在 `approvalIssues[].reason` 给出原因。

## 4. 配置：自定义模式、绑定与动作声明

默认目录 `config/governance/`（可用 `FACET_GOVERNANCE_DIR` 指定；绑定文件可用 `FACET_GOVERNANCE_BINDINGS_FILE` 指定）。也可用 `--dir <dir>` 指向测试/客户目录。

```
config/governance/
  README.md
  modes/*.yaml|*.json        # 自定义模式（schema governance-mode/1）
  bindings.yaml|json         # scope -> mode 绑定（schema governance-bindings/1）
  actions/*.yaml|*.json      # Ability 动作声明（schema action-descriptor/1）
```

没有 `bindings.yaml` 就表示未绑定任何模式：现有行为不变。

### 自定义模式

```yaml
schema: governance-mode/1
id: staging-free
version: 1
title: Staging 自由发布
defaultEffect: allow
rules:
  - id: deny-irreversible
    match:
      effects: [irreversible]
    decision: deny
  - id: require-release-ticket
    match:
      actions: ["site.publish"]
      resources: ["site:*@staging"]
    decision: require_approval
    approval:
      permission: governance.approve
      humanOnly: true
      expiresInMs: 1800000
      roles: [site_owner]
```

规则语义（多条规则/多个模式同时命中时）：

- 任意 `deny` → `deny`（deny 优先）。
- 任意 `require_checks` 未满足 → `require_checks`（附 `missingChecks`）。
- 任意 `require_approval` 没有满足全部要求的审批 → `require_approval`（附 `requirements.approvals` 与 `approvalIssues`）。
- `require_approval` 的审批记录必须满足对应规则的 permission/humanOnly/有效期；`roles` 会带进 requirements，供审批权限策略/调用方使用。
- 没有命中规则时按 `defaultEffect`（默认 `allow`；任一模式的 `defaultEffect: deny` 会收窄为 deny）。

### 绑定（未绑定 = 保持现状）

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

所有 `matches` 字段同时满足才命中；命中的绑定全部生效（更严格者胜）。显式 `--modes` / `modeIds` 优先于绑定。绑定引用未知模式会 fail-closed。

### 动作声明（Ability 暴露动作）

```yaml
schema: action-descriptor/1
action: release.apply
ability: release
effect: reversible
title: 应用发布
description: 把精确 SHA 的构建发布到指定环境服务
resourceTypes: [service]
```

`facet governance decide --action release.apply ...` 未显式给 `--ability` / `--effect` 时会从动作目录推断。

## 5. Ability / 流程接入方式

核心调用边界（Node 侧）：

```js
import { evaluateActionGovernance } from "../../lib/action-governance.js";
import { loadGovernanceConfig, resolveGovernanceModes } from "../../lib/action-governance-config.js";
import { createActionApprovalItem, loadActionApproval, consumeActionApproval } from "../../lib/action-governance-approval.js";

const config = loadGovernanceConfig({ env: process.env });
const request = { action: "release.apply", ability: "release", resource: "service:facet@production", effect: "reversible", params };
const { modes } = resolveGovernanceModes({ config, context: request });
const decision = evaluateActionGovernance({ ...request, rbac: rbacResult, modes, now: Date.now() });
// deny -> 停止
// require_checks -> 跑调用方检查，带 checks 重算
// require_approval -> 返回/写入 action_approval，等人工批准后带 approvals 重算
// allow -> 执行动作，consumeActionApproval(...) 记录回执
```

接入纪律：

1. 对外/mutating 动作的入口统一经过同一个 boundary；不要让某条路径绕过（治理最大风险是旁路）。
2. `rbac` 传入现有 `rbacEvaluate` 的结果；不要把 RBAC deny 交给治理层「再判断」。
3. 审批项通过 `createActionApprovalItem` / `facet governance request-approval` 写入统一 attention 队列；人通过 `facet attention approve/reject` 或网页拍板。
4. 动作执行回执复用现有部署/回滚回执 id 传给 `consume-approval --receipt`，与审计串联。
5. 默认不绑定模式；只有在明确需要生产发布审批的环境/服务上绑定 `production-release-approval`（或客户自定义模式）。

## 6. 与 Goal Loop / L5 的边界

- `goal-loop/1` 内核不判断「是否 L5」、不硬编码生产发布原则。
- 以后 Goal Loop（或其他调度器）驱动 release ability 时，release ability 在真正执行前调用动作治理边界；需要审批的环境通过配置绑定 `production-release-approval`，不需要的环境保持自动。
- 当前迭代交付：核心裁决引擎、预置模式、配置/绑定/动作目录加载、通用 `action_approval` 审批队列（PG）、CLI、网页 kind 展示；**具体 release ability 的执行器接入与生产上线滚动**属于后续消费方接入，不在本次伪造。

## 7. 验证

```bash
node --test lib/action-governance.test.mjs test/action-governance-cli.test.mjs
TIDE_ALLOW_PG_IN_TESTS=1 node --test test/action-governance-pg.test.mjs
node --test test/collab-attention-core.test.mjs
```

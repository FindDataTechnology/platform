---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：给已有岗位（tide-operator）开派发通道与技能，不改产品界面、不改用户可见能力"
---

# Proposal

## Why

`tide-coding-roles` 岗位包里已有 `tide-operator`（运维岗：按 playbook 处置集群与宿主故障、留证据、不写产品代码），但派发器 `scripts/tide-run-backlog.mjs` 的 `ROLE_AGENTS` 只有七个角色（implementer/verifier/reviewer/steward/dispatcher/proposer/planner），**没有 operator**。结果：`--role operator` 被当场拒绝，运维岗从来没有被派过一次活——今天的集群事故（cheap-8 磁盘压力、镜像被 GC 剪掉、IdP 502、facet 反复驱逐）全部由协调者手工处置，没有走岗位、没有 playbook、没有结构化证据。

## What Changes

- `ROLE_AGENTS` 增加 `operator: "tide-operator"`，并让卡级 role 白名单接受它（`PACK_AGENT_ROLES` 自动跟随）。
- 运维岗的**卡型**：`kind: operate`（与 implement/review/verify 并列），其交付是「按 playbook 执行 + 证据 + 结论」而不是文件改动；`deliverable: "none"`（判词即交付），但必须落 `notes/op-<ts>.md` 证据。
- 运维岗的**技能**：给 `tide-operator` 补 playbook 库（磁盘压力、镜像缺失、Pod 驱逐、上游 502、IdP 不可达、节点 NotReady 六类），每类含判据命令、处置步骤、回滚、证据格式。
- 运维岗的**派发入口**：owner 用 `--role operator` 派一张运维卡；必须有「只读优先」约束——涉及破坏性动作（删 pod、rolling restart、改节点）时必须先落计划再执行，且计划与执行都进证据。
- 角色纪律探针认识 operator：`probe-role-dispatch-compliance.mjs` 对 operate 卡的 byRole 判据为 `operator`。

## Capabilities

### New Capabilities
- `operator-dispatch`: 运维岗的可派发通道、卡型、证据契约与 playbook 库。

### Modified Capabilities
- 无（不改既有 spec 的 requirement，只在实现面加一条 dispatch 通道）。

## Impact

- `paas-tide/scripts/tide-run-backlog.mjs`：`ROLE_AGENTS` 加一项；`kind` 白名单加 `operate`。
- `paas-tide/scripts/probe-role-dispatch-compliance.mjs`：认识 operator 的 byRole。
- `fleet-packs/tide/tide-coding-roles`：给 `tide-operator` 补 skills（playbook 库），重新铸包发布。
- `paas-tide/lib/wave-ledger.js` 与 gate：`operate` 卡的验收判据（证据文件存在 + playbook 步骤可核）。

# Spec Delta

## Purpose

给运维岗（`tide-operator`）补一本可复制执行的「控制面 / 节点整机离线」playbook：外部判据、分级升级、带外动作清单、恢复后验证与证据格式。

## ADDED Requirements

### Requirement: 运维岗装备控制面离线 playbook

`tide-operator` 的 skills SHALL 包含 `tide-control-plane-outage-playbook`；该 playbook MUST 含五段：何时用、判据命令、分级与升级对象、带外动作清单、恢复后验证 + 证据格式，且每段给可复制命令。

#### Scenario: manifest 里有这本 playbook
- **WHEN** 读 `../fleet-packs/tide/tide-coding-roles/manifest.json` 的 `tide-operator.resources.skills` 与 `skills[]`
- **THEN** 含 `tide-control-plane-outage-playbook`，content 含五段标题关键词（何时用 / 判据 / 分级 / 带外 / 恢复后）

#### Scenario: 判据从集群外成立
- **WHEN** 逐条执行 playbook 第一段命令（tailscale status --json / nc -z … 6443 / journalctl -u k3s-agent）
- **THEN** 每条有可判读输出与判定；playbook 明写「控制面不在集群内，不能只靠 kubectl 判它自己」

### Requirement: 先验收据再复跑

playbook SHALL 要求 operator 在处置前先核对外部探针写的 `notes/probe-*.md`，并复跑至少一条判据命令记录真实输出，MUST NOT 直接采信 notes 里的话。

#### Scenario: 事故卡证据复核
- **GIVEN** 一张由 `ops-external-probe-operator-cards` 开的 `operate` 卡（notes/probe-*.md）
- **WHEN** operator 按 playbook 处置
- **THEN** notes/op-<ts>.md 里先有计划段、再复跑判据命令的输出、再三行结论

### Requirement: 分级与带外动作只给人

playbook SHALL 把「控制面节点 offline / 6443 不可达」定为 L2 并升级给 owner；带外重启 / 云控制台类动作 MUST 写明只由人执行，agent 仅做只读取证。

#### Scenario: L2 升级与动作边界
- **WHEN** 判据显示控制面节点 offline 且 6443 不可达
- **THEN** playbook 要求升级给 owner，并列出带外动作清单（云控制台 → 重启/开机 → 验证），明确 agent 不执行
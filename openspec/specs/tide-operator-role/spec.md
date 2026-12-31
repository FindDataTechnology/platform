# tide-operator-role Specification

## Purpose
TBD - created by archiving change ops-break-glass-operator. Update Purpose after archive.

## Requirements

### Requirement: 编制包含运维岗

tide 编制 MUST 包含 `tide-operator` 岗，与其余六岗同一铸造真源
（`fleet-packs/tide/tide-coding-roles/template.json`）。该岗持有集群诊断与
恢复的 playbook 技能，MUST NOT 持有产品代码的实现职责（不实施、不合并）。

#### Scenario: 铸造闸认七岗
- **WHEN** 对编制包跑 `cast_fleet_template.py --check`
- **THEN** 无 drift；`validatePackManifest` 通过；toolbox 拓扑闸认七岗一致

### Requirement: 首套节点故障 playbook

operator 岗 MUST 携带 `tide-node-incident-playbook` 技能，覆盖 2026-12-13
实测的四类 DiskPressure 形态：GC PATH 缺失（假成功）、cron 未排、rmp -a
误杀活 sandbox、taint 粘滞。每条 MUST 含判据命令、处置动作、验证命令与安全线。

#### Scenario: playbook 触发
- **WHEN** 任一 cheap 节点 DiskPressure=True 持续超过 2 个心跳
- **THEN** operator 按 playbook 取证（df/journalctl/taint）→ 处置（只清 notready / 点名删除 / GC 修复）→ 验证（DiskPressure=False + 公网探针 200）→ 证据落盘

### Requirement: 未知模型表不误拒

`KNOWN_HARNESS_MODELS` 中无模型表的 harness MUST 接受任意非空 model 声明
（运行时由 harness 自身校验）；有模型表的 harness MUST 继续拒跨家族模型。

#### Scenario: 新 harness 负例
- **WHEN** 声明 harness 无模型表且 model 任意值
- **THEN** `normalizeTaskPlan` 不报 `model_mismatch`；有模型表的 harness（如 doubao+fable）仍报

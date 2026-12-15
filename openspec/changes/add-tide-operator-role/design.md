# Design: add-tide-operator-role

## Context

- **编制的根是 pack template，不是 topology。** `fleet-packs/tide/tide-coding-roles/template.json`
  是铸造单一真源；`cast_fleet_template.py` 重铸后写 manifest。topology 闸
  （`server/tide-topology.js`）是消费者，不是根——加岗必须先改 template 再重铸。
- **当前六岗无运维岗**：roles manifest 无 `tide-operator`；topology 的
  `TIDE_ROLE_TOOLS` 与 CLI 动词双账均无第七岗。
- **今晚四类 DiskPressure 全是可判可写死的**：PATH 缺失 / cron 未排 / rmp -a
  误杀 / taint 粘滞。每条都有判据命令、处置动作、验证命令与安全线。
- **模型表兜底是顺路修复**：`KNOWN_HARNESS_MODELS` 无表时 `normalizeTaskPlan`
  误报 `model_mismatch`，新 harness 被拒在门外。

## Goals / Non-Goals

**Goals**

- 编制从六岗变七岗，`cast --check` 无 drift，topology 闸七岗一致。
- 首套节点故障 playbook 技能存在且被 operator 岗引用。
- `normalizeTaskPlan` 对无表 harness 不再误拒模型声明。

**Non-Goals**

- 不实施集群基础设施变更（operator 只诊断 + 处置 + 留证据）。
- 不做新的运维 UI/看板。
- 不迁移历史判词页或 playbook 记录。

## Decisions

**D1：template 是根，cast 重铸是唯一路径。**
加岗先改 `fleet-packs/tide/tide-coding-roles/template.json`，再 `cast_fleet_template.py`
重铸。topology 闸同步是消费者一致性检查，不是绕过闸。

**D2：playbook 技能独立成文件，operator 岗引用它。**
`tide-node-incident-playbook` 作为独立技能文件，operator 的 `resources.skills`
引用。技能内容按「判据 → 动作 → 验证 → 安全线」四段式写死。

**D3：模型表兜底用「无表 = 接受任意 model」语义。**
`KNOWN_HARNESS_MODELS` 无该 harness 条目时放行任意 model；有表时仍拒跨家族
（e.g. doubao + fable 仍报 `model_mismatch`）。

## Risks / Trade-offs

- **双仓延迟**：pack 半边在 fleet-packs 仓，本仓 gate 前恒红。红门是设计意图。
- **playbook 覆盖不全**：首套只覆盖四类实测形态，后续形态需追加技能文件。
- **topology 闸刚性**：双处不同改会判红——这是闸的保护，不是绕过它。

## Migration

无状态迁移。编制加岗后新 worker 可用 operator 岗；历史 worker 不变。
回滚 = 撤掉 template 中的 operator 岗声明 + topology 回到六岗。
# Spec Delta

## Purpose

运维岗的可派发通道把「集群/宿主故障处置」从协调者的手工作业变成一个有岗位、有 playbook、有证据、可复核的执行面。

## ADDED Requirements

### Requirement: 运维岗可被派发

派发器 SHALL 接受 `--role operator`，把卡派给 `tide-operator`；卡级 `kind: operate` SHALL 被 gate 认识。拒绝未知角色时 MUST 打印合法角色全集，不得静默回退到默认 lane。

#### Scenario: 派发被接受
- **WHEN** 执行 `tide-run-backlog --changes <id> --role operator`
- **THEN** 卡以 `tide-operator` 岗位领取，lane 里加载的是运维岗 persona 与 playbook 技能；不得退化成通用回合。

#### Scenario: 未知角色仍被拒
- **WHEN** 执行 `--role nosuchrole`
- **THEN** 打印合法角色全集并以非零退出，不派发任何卡。

### Requirement: operate 卡的交付是证据与结论

`kind: operate` 的卡 SHALL 声明 `deliverable: "none"`，其交付物是 `notes/op-<ts>.md` 证据文件（含判据命令、真实输出、处置步骤、回滚方式、结论），gate SHALL 以「证据文件存在且含判据命令与真实输出」为验收判据，不得因为「改了文件」而判过。

#### Scenario: 有证据才判过
- **GIVEN** 一张 operate 卡
- **WHEN** lane 落 `notes/op-<ts>.md` 且其中含判据命令与真实输出
- **THEN** gate 判 pass；缺证据文件或只有复述计划的，判 block 并点名缺哪一段。

#### Scenario: 破坏性动作必须先落计划
- **GIVEN** 处置步骤含删除 pod / rolling restart / 改节点标签
- **WHEN** lane 执行
- **THEN** 证据里必先有「计划段」（将做什么、影响面、回滚），执行段在后；缺计划段判 block。

### Requirement: playbook 库覆盖已知故障族

`tide-operator` 的技能 SHALL 至少覆盖六类已实测的故障族：磁盘压力、镜像被 GC 剪掉、Pod 驱逐、上游模型 502、IdP 不可达、节点 NotReady。每类 MUST 含：判据命令（可复制）、处置步骤、回滚方式、证据格式。

#### Scenario: 每类 playbook 可执行
- **WHEN** 读到某类 playbook
- **THEN** 其中的判据命令可直接复制执行并给出可判读的输出；不含「视情况而定」这类不可执行的段落。

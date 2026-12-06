# Spec Delta: fleet-machine-console

## ADDED Requirements

### Requirement: 机器期望态可声明共享工作区

壹座 SHALL 允许在机器的部署期望态中声明一个共享工作区定义：一个**盘地址**（本机路径、用户自托管主机地址、或平台托管卷地址）与一组受邀 agent/cell 成员。期望态修改 SHALL 只落云端期望表；生效 SHALL 继续由机器按自身节拍拉取并本地收敛（本能力 SHALL NOT 为生效而建立任何到机器的网络动作）。未声明工作区的机器，其期望态与行为 SHALL 与该能力引入前逐字节一致。

#### Scenario: 声明一个本机盘工作区

- **WHEN** 用户在机器详情声明工作区，盘地址为本机路径，成员为机上某两个 cell
- **THEN** 云端仅存该定义；机器下一拍拉取后，成员 cell 的 cwd 落到该盘路径，机器段随后经上报看到成员在工作区上

#### Scenario: 未声明逐字节等价

- **WHEN** 一台机器的期望态不含工作区声明
- **THEN** 其拉取、收敛、上报、UI 与该能力引入前一致

### Requirement: 认领快照作为纯元数据上报

机器 SHALL 在既有的 `cell_detail` 上报中附带工作区的认领快照：每个被认领工作单元的 `{unit, holder, state, age}`（`state` 为 running/stalled/dead）。该快照 SHALL 是**纯元数据**——MUST NOT 上行任何文件内容、prompt、会话内容、工具结果。快照缺失或过期 SHALL 如实标注陈旧，MUST NOT 静默当作当前事实。

#### Scenario: 认领快照上行且不含内容

- **WHEN** 机器按节拍上报，机器上有 cell 持有单元 u1
- **THEN** 上报含 `{unit:"u1", holder, state, age}`，且不含任何文件/会话/工具结果字段

#### Scenario: 快照陈旧标注

- **WHEN** 某机的认领快照样龄超过其上报节拍的数倍
- **THEN** 机器段把它标为陈旧，不当作当前认领事实

### Requirement: 工作区认领作为健康派生信号

机器视图 SHALL 从认领快照派生并上浮两类健康信号：**认领停滞**（某单元 `state` 为 stalled 或 dead）与**多 agent 冲突**（同一单元出现非本持有者的写入尝试记录，若可观测）。健康派生 SHALL 零出站探测——只读已上报的数据。

#### Scenario: 停滞单元上浮

- **WHEN** 某工作单元的认领快照 `state` 为 dead
- **THEN** 机器视图把该工作区标为需关注，并指名该单元

### Requirement: 机器详情提供共享工作区子区

机器详情 SHALL 提供「共享工作区」子区，呈现：盘地址与类型、成员 agent/cell 列表、当前认领快照（谁持有哪个单元）、以及建工作区/邀成员/查看的操作入口。该子区 SHALL 复用既有的机器生命周期外壳，MUST NOT 引入第二个机器配对或独立的机器接入路径。

#### Scenario: 在机器详情内建工作区

- **WHEN** 用户在一台已配对机器的详情里打开共享工作区子区并创建工作区
- **THEN** 定义落云端期望表；该机器的名册/健康/配对路径不受影响
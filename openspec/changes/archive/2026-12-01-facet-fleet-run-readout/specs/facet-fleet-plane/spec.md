# Spec Delta — facet-fleet-plane

## MODIFIED Requirements

### Requirement: 谦面只组织，不执行

谦面的舰队能力 SHALL 只覆盖组织面：舰队的声明与编辑、岗位与节奏、启停状态、模型与预算声明、决策项的呈现与答复记录。

谦面 MUST NOT 派发回合、MUST NOT 持有执行进程、MUST NOT 在本能力内产生 agent 输出。舰队是否真的在跑、跑在哪个 harness 上，由外部执行方决定并回报；谦面读面 MUST 把「未接入执行方」呈现为一个显式状态，MUST NOT 显示为「正在运行」。**谦面 SHALL 经只读跨域拉取，回映外部执行方对同一支队的运行事实（待拍板 / 回合 / 汇报 / 执行状态）——这是「由外部执行方回报」的读面落实；回映 MUST 只读，且「运行态可读 / 不可达 / 未接入」三态须如实区分，MUST NOT 只用一个笼统的「未接入」。**

岗位的执行 harness SHALL 作为声明被记录（可指向任意受支持的 harness），MUST NOT 在谦面侧硬编码某一种 harness。

#### Scenario: 没有执行方时如实显示

- **WHEN** 一个谦面舰队的岗位尚未接入任何执行方
- **THEN** 读面显示「未接入执行方」类显式状态，MUST NOT 显示为运行中或上次状态

#### Scenario: 有执行方时只读回映

- **WHEN** 谦面舰队关联到运行域且有运行数据
- **THEN** 读面只读呈现其运行事实，仍不显示为「谦面自身在运行」

#### Scenario: 不产生回合

- **WHEN** 一个谦面舰队被设为启用
- **THEN** 谦面不启动任何执行进程、不派发任何回合

#### Scenario: harness 是声明不是实现

- **WHEN** 查看某岗位的执行 harness 声明
- **THEN** 该声明可指向任一受支持的 harness 名，且谦面代码中不存在「只接受某一种 harness」的硬编码分支

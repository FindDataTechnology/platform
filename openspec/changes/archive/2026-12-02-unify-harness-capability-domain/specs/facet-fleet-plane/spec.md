# Spec Delta

## MODIFIED Requirements

### Requirement: 谦面只组织，不执行

谦面的舰队能力 SHALL 只覆盖组织面：舰队的声明与编辑、岗位与节奏、启停状态、模型与预算声明、决策项的呈现与答复记录。

谦面 MUST NOT 派发回合、MUST NOT 持有执行进程、MUST NOT 在本能力内产生 agent 输出。舰队是否真的在跑、跑在哪个 harness 上，由外部执行方决定并回报；谦面读面 MUST 把「未接入执行方」呈现为一个显式状态，MUST NOT 显示为「正在运行」。谦面 SHALL 经只读跨域拉取，回映外部执行方对同一支队的运行事实（待拍板 / 回合 / 汇报 / 执行状态）——这是「由外部执行方回报」的读面落实；回映 MUST 只读，且「运行态可读 / 不可达 / 未接入」三态须如实区分，MUST NOT 只用一个笼统的「未接入」。接入执行方时，谦面 MAY 经标准协议转达主人对决策的答复与启停，但该转达 MUST NOT 被实现为自行执行——谦面仍不跑、不派发、不产生输出。

岗位的执行 harness SHALL 作为声明被持久记录在岗位行上（不是只呈现在读面）。谦面的组织面 MUST NOT 硬编码某一种 harness，存储层 SHALL 接受任意已声明的 harness 名；需要 catalog 校验的写面（如壹座舰队管理）SHALL 只接受 harness catalog 中带 `execute` facet 的 id（openspec: harness-catalog）。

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

#### Scenario: 接入后转达仍不执行

- **WHEN** 主人对一支已接入执行方的舰队答复决策或启停
- **THEN** 谦面把动作转达给执行方（经运行域既有决策/启停口），自身不派发回合、不持有执行进程

#### Scenario: harness 声明被持久化

- **WHEN** 一个岗位被设置执行 harness 后重新读取该舰队
- **THEN** 该岗位行返回此前设置的 harness id，而不是每次读回默认值或空值

#### Scenario: 非法 harness id 被拒

- **WHEN** 一个启用 catalog 校验的写面（壹座舰队管理）收到不在 catalog 中、或不带 execute facet 的 harness id
- **THEN** 写入被拒并说明原因，岗位原有声明不变

### Requirement: 管理面覆盖组织动作且不落空壳

谦面的团队管理面 SHALL 让 owner 在本域完成：重命名舰队、行内编辑岗位的节奏 / KPI 槽位 / 执行 harness 声明、查看编排边、查看并答复决策项、归档舰队。执行 harness 的行内编辑 SHALL 从一个带 `execute` facet 的 catalog id 列表中选择，并 SHALL 持久化到岗位行。从创作台铸造成功进入团队管理 SHALL 落到由该 pack 编制生成的真舰队，MUST NOT 落到岗位为空的空壳舰队。

源自平台导入（`origin=platform`）的舰队 SHALL 呈现为只读并显式说明原因，其任何写操作 SHALL 被拒。

舰队「未接入执行方」SHALL 作为一个显式状态常显，MUST NOT 显示为运行中；如提供跨域「在平台运行」出口，SHALL 仅在用户主动点击时触发。

#### Scenario: 铸造后进入真舰队

- **WHEN** 用户在创作台完成一次铸造并点击「进入团队管理」
- **THEN** 打开的舰队含该 pack 声明的全部岗位与编排边，而非空壳

#### Scenario: 岗位节奏可在本域改

- **WHEN** owner 在管理面修改某岗位的 cadence 后重新打开该舰队
- **THEN** 该岗位显示为修改后的 cadence，且其它岗位未受影响

#### Scenario: 岗位 harness 可在本域改

- **WHEN** owner 在管理面把一个岗位的执行 harness 改为另一个 catalog id 后重新打开该舰队
- **THEN** 该岗位显示为新的 harness id，且其它岗位未受影响

#### Scenario: 导入舰队只读

- **WHEN** owner 打开一个源自平台导入的舰队
- **THEN** 管理动作不可用且说明只读原因；尝试写入被拒并给出原因

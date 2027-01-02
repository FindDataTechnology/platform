# facet-fleet-plane Specification

## Purpose
TBD - created by archiving change facet-owns-its-fleets. Update Purpose after archive.

## Requirements

### Requirement: FACET 持有自己的舰队组织数据

FACET SHALL 用自己的数据存储保存舰队组织数据（舰队、岗位、节奏、KPI 槽位、编排边、决策项），MUST NOT 通过反向代理、共享数据库或跨进程调用从其他部署读取这些数据。

该存储 SHALL 与 FACET 已有的自持存储（创作台文档库）同一形态：本侧 SQLite 文件、独立生命周期、独立备份，随 FACET 进程部署。

舰队数据 SHALL 记录其来源（本域创建 / 从平台导入），供读面判断可写性；从外部导入的舰队 MUST NOT 在 FACET 被当作本域权威数据修改。

#### Scenario: 壹座全停时舰队组织面仍可读

- **WHEN** 所有壹座进程停止后，访问 FACET 的舰队列表与某个舰队的组织详情
- **THEN** 列表与组织详情正常返回，不出现「上游不可达」类错误

#### Scenario: 数据不来自代理

- **WHEN** 检查 FACET 舰队读取路径的实现
- **THEN** 它读的是 FACET 本侧数据库，MUST NOT 是转发到其他主机的 HTTP 代理

#### Scenario: 来源可辨

- **WHEN** 一个从平台导入的舰队在 FACET 被打开
- **THEN** 读面标明其来源，且该舰队的写操作被拒绝并说明原因

### Requirement: 造完之后在同一个域里管

FACET 的创作面在完成「铸造发布」后 SHALL 提供在本域内继续管理该团队的路径，该路径 SHALL 通向由该编制落成的真舰队组织，MUST NOT 把用户强制弹出到另一个域名才能管理，也 MUST NOT 把用户引到一个岗位为空的空壳舰队。

跨域深链 MAY 保留为「在平台打开」的显式可选出口，但 MUST NOT 是唯一出口，且 MUST 在用户主动选择时触发（不得在铸造完成后自动打开新窗口）。

#### Scenario: 铸造后停在 FACET

- **WHEN** 用户在 FACET 创作台完成一次铸造发布
- **THEN** 页面提供在本域进入该团队管理面的入口，且不自动打开其他域名的新窗口

#### Scenario: 铸造后落点非空壳

- **WHEN** 用户从铸造成功处进入团队管理
- **THEN** 打开的舰队带着该 pack 的编制（岗位与编排边），不是仅有名字的空壳

#### Scenario: 跨域出口仍在但需主动选择

- **WHEN** 用户希望改在平台上管理这个团队
- **THEN** 存在一个显式的「在平台打开」动作，点击后才发生跨域跳转

### Requirement: FACET 只组织，不执行

FACET 的舰队能力 SHALL 只覆盖组织面：舰队的声明与编辑、岗位与节奏、启停状态、模型与预算声明、决策项的呈现与答复记录。

FACET MUST NOT 派发回合、MUST NOT 持有执行进程、MUST NOT 在本能力内产生 agent 输出。舰队是否真的在跑、跑在哪个 harness 上，由外部执行方决定并回报；FACET 读面 MUST 把「未接入执行方」呈现为一个显式状态，MUST NOT 显示为「正在运行」。FACET SHALL 经只读跨域拉取，回映外部执行方对同一支队的运行事实（待拍板 / 回合 / 汇报 / 执行状态）——这是「由外部执行方回报」的读面落实；回映 MUST 只读，且「运行态可读 / 不可达 / 未接入」三态须如实区分，MUST NOT 只用一个笼统的「未接入」。接入执行方时，FACET MAY 经标准协议转达主人对决策的答复与启停，但该转达 MUST NOT 被实现为自行执行——FACET 仍不跑、不派发、不产生输出。

岗位的执行 harness SHALL 作为声明被持久记录在岗位行上（不是只呈现在读面）。FACET 的组织面 MUST NOT 硬编码某一种 harness，存储层 SHALL 接受任意已声明的 harness 名；需要 catalog 校验的写面（如壹座舰队管理）SHALL 只接受 harness catalog 中带 `execute` facet 的 id（openspec: harness-catalog）。

#### Scenario: 没有执行方时如实显示

- **WHEN** 一个 FACET 舰队的岗位尚未接入任何执行方
- **THEN** 读面显示「未接入执行方」类显式状态，MUST NOT 显示为运行中或上次状态

#### Scenario: 有执行方时只读回映

- **WHEN** FACET 舰队关联到运行域且有运行数据
- **THEN** 读面只读呈现其运行事实，仍不显示为「FACET 自身在运行」

#### Scenario: 不产生回合

- **WHEN** 一个 FACET 舰队被设为启用
- **THEN** FACET 不启动任何执行进程、不派发任何回合

#### Scenario: harness 是声明不是实现

- **WHEN** 查看某岗位的执行 harness 声明
- **THEN** 该声明可指向任一受支持的 harness 名，且 FACET 代码中不存在「只接受某一种 harness」的硬编码分支

#### Scenario: 接入后转达仍不执行

- **WHEN** 主人对一支已接入执行方的舰队答复决策或启停
- **THEN** FACET 把动作转达给执行方（经运行域既有决策/启停口），自身不派发回合、不持有执行进程

#### Scenario: harness 声明被持久化

- **WHEN** 一个岗位被设置执行 harness 后重新读取该舰队
- **THEN** 该岗位行返回此前设置的 harness id，而不是每次读回默认值或空值

#### Scenario: 非法 harness id 被拒

- **WHEN** 一个启用 catalog 校验的写面（壹座舰队管理）收到不在 catalog 中、或不带 execute facet 的 harness id
- **THEN** 写入被拒并说明原因，岗位原有声明不变

### Requirement: 两个宿主的舰队呈现不分叉

FACET 的舰队呈现 SHALL 复用与壹座相同的渲染实现（同一组件、同一视图模型），宿主之间只允许在外壳（页面框架、导航）与可写性上不同。

同一舰队的组织事实（岗位、节奏、槽位键、编排边）在两个宿主上 SHALL 逐字段一致；MUST NOT 出现「同一个团队在两个域名长得不一样」。**岗位的「本地 / 已从源移除」此类来源徽标 SHALL 由共享视图模型携带并由共享渲染呈现，两宿主一致可见；同一批岗位/边 MUST NOT 在任何宿主被重复渲染。**

#### Scenario: 同一团队两处同构

- **WHEN** 同一个舰队的组织详情分别在 FACET 与壹座打开
- **THEN** 岗位列表、节奏、KPI 槽位键、编排边逐字段一致，且来源徽标一致可见

#### Scenario: 只读分享面仍然只读

- **WHEN** 访客打开一个团队分享链接
- **THEN** 该页仍不提供任何写操作，与本次新增的管理面无权限混用

### Requirement: 铸造产出的团队编制可在本域落成舰队组织

FACET 创作台铸造发布一份携带 `fleet` 段的 team pack 后，系统 SHALL 能把该已发布版本的编制（岗位、节奏、KPI 槽位、执行 harness 声明、编排边）落成本域的舰队组织行（`fleets` + `fleet_members` + `fleet_edges`），经一个本域接口完成，不依赖其他部署在线。

落地 SHALL 复用与壹座装台器同一份编制校验，产出形状跨宿主一致；岗位与编排边的引用 SHALL 解析为落库后的真实 id。

同一 owner 对同一 pack 重复落地 SHALL 幂等：存在源自同一 pack 且未删除的舰队时返回该舰队，MUST NOT 铸造孪生舰队。

携带不到 `fleet` 段（或编制非法）的 pack SHALL 被拒收，并 MUST NOT 留下任何舰队行、岗位行或编排边。

落成的舰队 SHALL `origin=facet`、出生状态为暂停，且不接入任何执行方。

#### Scenario: 铸造后编制落成可管理舰队

- **WHEN** 用户铸造一个含 3 岗位与 2 条编排边的 team pack，并经本域落地接口提交该 packId
- **THEN** 本域出现一个包含 3 个岗位、2 条编排边的舰队，状态为暂停，执行方显示为未接入

#### Scenario: 重复落地不铸孪生

- **WHEN** 同一 owner 对同一 pack 再次落地
- **THEN** 返回既有舰队，不新增第二个舰队

#### Scenario: 无编制不留残留

- **WHEN** 对一份不携带 fleet 段的 pack 调用落地接口
- **THEN** 请求被拒（客户端错误口径），且该 owner 名下不出现任何新舰队、岗位或编排边

### Requirement: 管理面覆盖组织动作且不落空壳

FACET 的团队管理面 SHALL 让 owner 在本域完成：重命名舰队、行内编辑岗位的节奏 / KPI 槽位 / 执行 harness 声明、查看编排边、查看并答复决策项、归档舰队。从创作台铸造成功进入团队管理 SHALL 落到由该 pack 编制生成的真舰队，MUST NOT 落到岗位为空的空壳舰队。

源自平台导入（`origin=platform`）的舰队 SHALL 呈现为只读并显式说明原因，其任何写操作 SHALL 被拒。

舰队「未接入执行方」SHALL 作为一个显式状态常显，MUST NOT 显示为运行中；如提供跨域「在平台运行」出口，SHALL 仅在用户主动点击时触发。

#### Scenario: 铸造后进入真舰队

- **WHEN** 用户在创作台完成一次铸造并点击「进入团队管理」
- **THEN** 打开的舰队含该 pack 声明的全部岗位与编排边，而非空壳

#### Scenario: 岗位节奏可在本域改

- **WHEN** owner 在管理面修改某岗位的 cadence 后重新打开该舰队
- **THEN** 该岗位显示为修改后的 cadence，且其它岗位未受影响

#### Scenario: 导入舰队只读

- **WHEN** owner 打开一个源自平台导入的舰队
- **THEN** 管理动作不可用且说明只读原因；尝试写入被拒并给出原因

### Requirement: 组织面的归档必须到达运行面

对一个有运行域实体的 linked 舰队，FACET SHALL 把归档状态传播到运行域，使运行域该舰队同样进入终止态。MUST NOT 只在 FACET 侧改写本地状态而运行域继续运行。

按「FACET 只组织，不执行」的本义，归档的执行（停止回合、回收运行态）SHALL 在运行域完成，FACET 通过状态回映呈现结果，SHALL NOT 在本能力内直接派发回合或停止执行进程。

#### Scenario: 归档传播到运行面

- **WHEN** 主人在 FACET 把一个 linked 舰队归档
- **THEN** 运行域对应舰队变为归档态
- **AND** 它不再按节奏跑回合

#### Scenario: 运行面不接收则不算归档成功

- **WHEN** 运行域拒绝了归档请求
- **THEN** FACET 不把本地状态改成归档（或回滚）
- **AND** 接口返回失败，两端状态不分叉

### Requirement: 两端状态必须一致

同一支 linked 舰队的组织状态与运行状态 SHALL 一致：FACET 读到的归档态与运行域记载一致，运行域读到的归档态与 FACET 记载一致。归档、激活、暂停三态的跨域传播 MUST NOT 出现「读面说停了、执行没停」的分歧；跨域读面 MUST 如实回映运行域真实状态，MUST NOT 用本地状态冒充运行状态。

#### Scenario: 归档后读面一致

- **WHEN** 一支 linked 舰队经 FACET 归档成功
- **THEN** FACET 读面显示归档态，运行域记载该舰队为归档态，不会在后续回合中重新运行

#### Scenario: 回映不回写

- **WHEN** FACET 回映某支舰队的运行状态
- **THEN** 它只读运行域并如实呈现，不改写运行域的任何状态数据

# Spec Delta

## ADDED Requirements

### Requirement: 岗位可编队（增删改名调序设 parent）

谦面的团队管理面 SHALL 允许 owner 对舰队的岗位做组织编辑：新增岗位、删除岗位、改岗位名、调整顺序、设置父子（parent）。

新增与删除 SHALL 经本域接口落到该舰队自己的存储；MUST NOT 派发回合、MUST NOT 反写源文档（属于实例本地编队）。删除一个岗位 SHALL 同时处理引用它的编排边（边端点消失则一并移除），不留悬空边。

权限与只读口径与既有管理动作一致：`origin=platform` 的镜像舰队 SHALL 拒绝这些写并说明原因。

#### Scenario: 新增岗位

- **WHEN** owner 在舰队新增一个岗位并保存
- **THEN** 舰队出现该岗位，其来源标记为 owner（非源模板），且不触发任何回合

#### Scenario: 删除岗位并清理其边

- **WHEN** owner 删除一个被某条 handoff 边引用的岗位
- **THEN** 该岗位被移除，引用它两端的边也一并移除，不留下指向不存在岗位的边

#### Scenario: 改名/调序/设 parent

- **WHEN** owner 改岗位名、把它上移、或设为另一岗位的子节点
- **THEN** 岗位的 title / 顺序 / parent 如实更新，其余岗位不受影响

### Requirement: 编排边可增删（限可表达类，其余如实降级）

谦面 SHALL 允许 owner 增删舰队编排边中 `facet` 存储能表达的类别（`handoff`、`dispatch`）。边两端 SHALL 指向本舰队现存的岗位。

对其余类别（`trigger`、`fanout`、`event`——依赖 cron 调度、targets 集合或外部信号源，属执行配置），谦面 SHALL NOT 提供编辑，并 SHALL 如实提示「此类编排需在平台（运行域）配置」，MUST NOT 静默接受或伪造落库。

#### Scenario: 增加一条 handoff 边

- **WHEN** owner 选择两个现存岗位并添加 handoff 边
- **THEN** 该边落库并在结构区可见；端点若不存在则拒绝

#### Scenario: 不可表达类被如实拒绝

- **WHEN** owner 试图添加 trigger / fanout / event 类边
- **THEN** 系统拒绝并可理解地说明去平台配置，不创建任何边

## MODIFIED Requirements

### Requirement: 重建按岗位对齐合并，保留主人改动

当主人对一支来自 pack 的舰队显式发起重建（应用源 pack 的新版本）时，系统 SHALL 以岗位 `ref` 为新旧编制的对齐键做**合并**，MUST NOT 无差别删除全部成员再重插。

- 新旧都存在的岗位：系统 SHALL 保留主人在舰队行已有的声明改动（cadence、kpiSlots、harness、title），只补新版带来的结构性变化。
- 新版新增的岗位：SHALL 追加。
- 新版已删除的岗位：SHALL 标记为「已从源移除」并保留其行与主人的改动，MUST NOT 静默删除。
- **owner 手动新增的岗位（来源标记为 owner，非源模板）：SHALL 永久保留，MUST NOT 被判为「已从源移除」，MUST NOT 被重建删除**——它们属于主人的实例本地编队，不是源模板的一部分。
- 编排边 SHALL 按 (kind, from-ref, to-ref) 对齐：两端仍在的保留，新增的追加，失效的标废弃；引用了 owner 岗位的边 SHALL 同样保留。

#### Scenario: 主人的岗位改动在重建后保留

- **WHEN** 主人在谦面修改了某岗位的 cadence，随后源 pack 重铸了新版本并触发重建
- **THEN** 该岗位保留主人修改后的 cadence，不被新版值覆盖

#### Scenario: owner 新增岗位不被重铸误删

- **WHEN** 主人在谦面新增了一个不在源模板中的岗位，随后源 pack 重铸并触发重建
- **THEN** 主人新增的岗位仍在，且未被标记为「已从源移除」

#### Scenario: 新增岗位追加、删除岗位标废弃

- **WHEN** 源 pack 新版新增一个岗位、并移除了另一个源岗位，主人重建
- **THEN** 新增岗位出现在舰队中；被移除的源岗位显示为「已从源移除」且其行仍在，未被静默删

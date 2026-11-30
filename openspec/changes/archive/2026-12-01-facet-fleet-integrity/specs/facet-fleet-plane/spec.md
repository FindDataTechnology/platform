# Spec Delta

## ADDED Requirements

### Requirement: 删岗重挂子节点，parent 关系不成环

删除一个岗位时，系统 SHALL 把「父指向被删岗」的子岗位重挂为根（parentId 置空），并 SHALL 保留这些岗位；MUST NOT 让它们的 parentId 悬空指向已不存在的岗。删除岗位 SHALL 同时移除引用它的编排边（沿用既有规则）。

设置岗位的 parent 时，系统 SHALL 拒绝任何会形成环的赋值（从目标父沿父链向上，若抵达当前岗即成环），并 MUST NOT 落库。读面构建组织树时 SHALL 对环做防御（已在环上的树 SHALL 正常有限渲染，MUST NOT 无限递归）。

#### Scenario: 删父岗，子岗成根不丢

- **WHEN** owner 删除一个岗位，而另一个岗位以它为父
- **THEN** 子岗位仍存在，其 parentId 变为空（成根），引用了被删岗的边被移除

#### Scenario: 设父成环被拒

- **WHEN** owner 把岗位 A 的父设为 B，而 B 的父（直接或间接）已是 A
- **THEN** 请求被拒（客户端错误口径），parentId 不被写入，库不形成环

#### Scenario: 历史环不致命

- **WHEN** 一个已含父关系环的舰队被组织树读取
- **THEN** 读取正常完成、不无限递归，环上的岗位仍可见

### Requirement: 编排边去重

当 owner 添加一条编排边，而本舰队已存在同 (kind, from, to) 的边时，系统 SHALL 不创建重复边，SHALL 返回既有边（幂等），MUST NOT 写第二条相同边。

#### Scenario: 同一对端点的同种边只存一条

- **WHEN** owner 对同一 (kind, from, to) 连续添加两次
- **THEN** 舰队里该边只有一条；第二次返回既有边而非新增

## MODIFIED Requirements

### Requirement: 岗位可编队（增删改名调序设 parent）

谦面的团队管理面 SHALL 允许 owner 对舰队的岗位做组织编辑：新增岗位、删除岗位、改岗位名、调整顺序、设置父子（parent）。

新增与删除 SHALL 经本域接口落到该舰队自己的存储；MUST NOT 派发回合、MUST NOT 反写源文档（属于实例本地编队）。删除一个岗位 SHALL 同时处理引用它的编排边（边端点消失则一并移除），不留悬空边；**并 SHALL 按「删岗重挂子节点」要求重挂其子岗位，不使子岗 parentId 悬空。设置 parent SHALL 拒绝成环。**

成员编辑在携带乐观锁令牌（更新时刻）与库中不符时 SHALL 拒绝为冲突（409），避免同岗并发改写的静默覆盖；未携带令牌时行为与既往一致。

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

#### Scenario: 并发改同岗冲突

- **WHEN** owner 携带的更新时间与岗位当前更新时间不符时提交编辑
- **THEN** 返回冲突（409），不静默覆盖他人改动

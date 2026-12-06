# facet-fleet-plane Specification

## Purpose
TBD - created by archiving change facet-owns-its-fleets. Update Purpose after archive.

## Requirements

### Requirement: 谦面持有自己的舰队组织数据

谦面 SHALL 用自己的数据存储保存舰队组织数据（舰队、岗位、节奏、KPI 槽位、编排边、决策项），MUST NOT 通过反向代理、共享数据库或跨进程调用从其他部署读取这些数据。

该存储 SHALL 与谦面已有的自持存储（创作台文档库）同一形态：本侧 SQLite 文件、独立生命周期、独立备份，随谦面进程部署。

舰队数据 SHALL 记录其来源（本域创建 / 从平台导入），供读面判断可写性；从外部导入的舰队 MUST NOT 在谦面被当作本域权威数据修改。

#### Scenario: 壹座全停时舰队组织面仍可读

- **WHEN** 所有壹座进程停止后，访问谦面的舰队列表与某个舰队的组织详情
- **THEN** 列表与组织详情正常返回，不出现「上游不可达」类错误

#### Scenario: 数据不来自代理

- **WHEN** 检查谦面舰队读取路径的实现
- **THEN** 它读的是谦面本侧数据库，MUST NOT 是转发到其他主机的 HTTP 代理

#### Scenario: 来源可辨

- **WHEN** 一个从平台导入的舰队在谦面被打开
- **THEN** 读面标明其来源，且该舰队的写操作被拒绝并说明原因

### Requirement: 造完之后在同一个域里管

谦面的创作面在完成「铸造发布」后 SHALL 提供在本域内继续管理该团队的路径，该路径 SHALL 通向由该编制落成的真舰队组织，MUST NOT 把用户强制弹出到另一个域名才能管理，也 MUST NOT 把用户引到一个岗位为空的空壳舰队。

团队管理面 SHALL 呈现该舰队的来源 pack 与来源版本，并提供回到源头文档继续编辑的路径；**创作台的源文档 SHALL 显示它已部署到的舰队（数量与跳转），使「造 → 管 → 改 → 再落地」在本域内双向可导航。**

跨域深链 MAY 保留为「在平台打开」的显式可选出口，但 MUST NOT 是唯一出口，且 MUST 在用户主动选择时触发（不得在铸造完成后自动打开新窗口）。

#### Scenario: 铸造后停在谦面

- **WHEN** 用户在谦面创作台完成一次铸造发布
- **THEN** 页面提供在本域进入该团队管理面的入口，且不自动打开其他域名的新窗口

#### Scenario: 铸造后落点非空壳

- **WHEN** 用户从铸造成功处进入团队管理
- **THEN** 打开的舰队带着该 pack 的编制（岗位与编排边），不是仅有名字的空壳

#### Scenario: 来源可回源

- **WHEN** 用户在团队管理面查看一个由 pack 落成的舰队
- **THEN** 面呈现来源 pack id 与版本，并提供「在创作台打开」的回到源头文档的路径

#### Scenario: 文档可反查其已部署的舰队

- **WHEN** 用户打开一份已部署过的源文档
- **THEN** 文档面显示「已部署到 N 支舰队」并可跳转到该舰队；从未部署则如实显示「尚未部署」

#### Scenario: 跨域出口仍在但需主动选择

- **WHEN** 用户希望改在平台上管理这个团队
- **THEN** 存在一个显式的「在平台打开」动作，点击后才发生跨域跳转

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

### Requirement: 两个宿主的舰队呈现不分叉

谦面的舰队呈现 SHALL 复用与壹座相同的渲染实现（同一组件、同一视图模型），宿主之间只允许在外壳（页面框架、导航）与可写性上不同。

同一舰队的组织事实（岗位、节奏、槽位键、编排边）在两个宿主上 SHALL 逐字段一致；MUST NOT 出现「同一个团队在两个域名长得不一样」。**岗位的「本地 / 已从源移除」此类来源徽标 SHALL 由共享视图模型携带并由共享渲染呈现，两宿主一致可见；同一批岗位/边 MUST NOT 在任何宿主被重复渲染。**

#### Scenario: 同一团队两处同构

- **WHEN** 同一个舰队的组织详情分别在谦面与壹座打开
- **THEN** 岗位列表、节奏、KPI 槽位键、编排边逐字段一致，且来源徽标一致可见

#### Scenario: 只读分享面仍然只读

- **WHEN** 访客打开一个团队分享链接
- **THEN** 该页仍不提供任何写操作，与本次新增的管理面无权限混用

### Requirement: 铸造产出的团队编制可在本域落成舰队组织

谦面创作台铸造发布一份携带 `fleet` 段的 team pack 后，系统 SHALL 能把该已发布版本的编制（岗位、节奏、KPI 槽位、执行 harness 声明、编排边）落成本域的舰队组织行（`fleets` + `fleet_members` + `fleet_edges`），经一个本域接口完成，不依赖其他部署在线。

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

### Requirement: 舰队记录并检测其源 pack 版本

谦面从某个 pack 落成舰队时，SHALL 记录该 pack 的铸造版本（与源 pack id 并列）。当同一 owner 对同一 pack 再次落地、且 pack 已发布更新的版本时，系统 SHALL 检测到「源有新版本未应用」，MUST NOT 静默返回既有舰队并假装已应用。

检测到陈旧时，落地响应 SHALL 明示 `{ staleSource: { fleetPackVersion, latestPackVersion } }`，既有舰队 SHALL 保持其当前结构不变（除非主人显式要求重建）。

源版本未知（旧行无版本记录）时，系统 SHALL 按「未知」处理：MUST NOT 假定其等于最新版本，也 MUST NOT 假定其陈旧。

#### Scenario: 重铸后检测到陈旧，不静默覆盖

- **WHEN** owner 的舰队来自某 pack 的 v1，随后该 pack 重铸为 v2，owner 再次请求落地同一 pack
- **THEN** 响应携带 `staleSource`（fleetPackVersion=1，latestPackVersion=2），且舰队结构仍是 v1，未被静默改动

#### Scenario: 源版本未知不误判

- **WHEN** 一个无 `source_pack_version` 记录的旧舰队再次被请求落地
- **THEN** 系统不把它判为陈旧、也不判为最新，不触发静默重建

### Requirement: 重建结构是主人显式的破坏性选择

当检测到陈旧时，把舰队的成员与编排边替换为新版 pack 的编制 SHALL 是一次主人显式、了解后果的选择，MUST NOT 默认发生。

显式重建时，系统 SHALL 保留舰队的身份（id）、启停状态与已发布分享 slug，仅替换成员与编排边；MUST NOT 在未获显式选择时替换结构。

#### Scenario: 保留我的修改是默认

- **WHEN** 检测到陈旧，owner 不作重建选择
- **THEN** 舰队结构保持不变，owner 在谦面所做的编辑不被覆盖

#### Scenario: 显式重建替换结构但保留身份

- **WHEN** owner 对陈旧舰队显式选择「按新版重建」
- **THEN** 成员与编排边变为新版 pack 的编制，舰队 id、状态、分享 slug 保持不变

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

### Requirement: 重建前给出差异预览

重建是一次破坏性操作，系统 SHALL 在写入前计算并向主人呈现差异：新增（added）、保留主人改动的更新（kept-edits）、源已移除（removed）。仅在主人确认后写入；取消则不改变舰队。

#### Scenario: 重建需先确认差异

- **WHEN** 主人对陈旧舰队发起重建
- **THEN** 系统先呈现 `{added, removed, kept-edits}` 摘要与一句后果说明，主人确认后才落库；取消则舰队结构不变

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

### Requirement: 编排边可增删（限可表达类，其余如实降级）

谦面 SHALL 允许 owner 增删舰队编排边中 `facet` 存储能表达的类别（`handoff`、`dispatch`）。边两端 SHALL 指向本舰队现存的岗位。

对其余类别（`trigger`、`fanout`、`event`——依赖 cron 调度、targets 集合或外部信号源，属执行配置），谦面 SHALL NOT 提供编辑，并 SHALL 如实提示「此类编排需在平台（运行域）配置」，MUST NOT 静默接受或伪造落库。

#### Scenario: 增加一条 handoff 边

- **WHEN** owner 选择两个现存岗位并添加 handoff 边
- **THEN** 该边落库并在结构区可见；端点若不存在则拒绝

#### Scenario: 不可表达类被如实拒绝

- **WHEN** owner 试图添加 trigger / fanout / event 类边
- **THEN** 系统拒绝并可理解地说明去平台配置，不创建任何边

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

### Requirement: 团队与结构只呈现一份，两宿主同构仅差写槽

谦面的团队详情 SHALL 由与壹座共享的同一渲染实现呈现团队岗位与编排结构，MUST NOT 在宿主机壳里另搭一套重复的成员/边列表。同一批岗位、同一条编排边在页面上 SHALL 只呈现一次。

「本地（owner 新增）」与「已从源移除」这类成员徽标 SHALL 由该共享渲染实现呈现，从而在两个宿主都可见；MUST NOT 只在某一宿主可见。

两个宿主的呈现差异 SHALL 仅在「是否提供写操作」：可写的宿主（owner 自己的谦面舰队）SHALL 在岗位/结构上提供编辑、增删、改父、编排增删；只读宿主（壹座 cockpit、`origin=platform` 镜像、匿名分享）SHALL NOT 提供这些写操作，且 SHALL 呈现同样的只读徽标与结构。

#### Scenario: 岗位只出现一次

- **WHEN** owner 打开一个含多岗位的谦面团队详情
- **THEN** 每个岗位在页面上只出现一次，该处既可看到徽标也可进行编辑/删除，不再有第二份只读副本

#### Scenario: 编排边只出现一次且可编

- **WHEN** 团队有一条编排边且宿主可写
- **THEN** 该边只呈现一次，并提供增删能力

#### Scenario: 壹座 cockpit 只读同构

- **WHEN** 在壹座 cockpit（或只读镜像）查看同一团队
- **THEN** 岗位与结构呈现与谦面一致、含同样的徽标，但不提供任何写操作

### Requirement: 舰队编制可含外部 A2A 成员并只读呈现身份与健康

谦面舰队编制 SHALL 支持外部 A2A 成员（模板 `existing-a2a` 承载），并在详情中只读呈现其 agent 身份与健康。健康信息 MUST 反映其采集时间；陈旧或未知的健康 MUST 标为未知，MUST NOT 呈现为当前在线。

#### Scenario: 外部 A2A 成员可见

- **WHEN** 一个舰队的编制含一名外部 A2A 成员
- **THEN** 详情列出该成员并显示其 agent 身份，健康为「未知」时如实标注，不显示为在线

#### Scenario: 未知健康不冒充在线

- **WHEN** 某 A2A 成员没有可用的新鲜健康记录
- **THEN** 详情显示「健康未知」，MUST NOT 显示为在线

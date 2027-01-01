# pack-face-references Specification

## Purpose
pack 的 MCP 引用可以指名 registry 的聚合面（face / virtual MCP server），并且同一个名字在发布校验、供给目录、cell 安装、编辑器写入四处解析到同一端点与同一工具面。这是「声明的面」与「安装的面」一致性的契约，防止发布闸按 face 的工具集放行、安装却接到后端全集。

## Requirements

### Requirement: pack 的 MCP 引用可以指名 registry 的聚合面

pack manifest 的每条 MCP 引用 SHALL 能显式声明它指向 registry 的聚合面（face）而不是同名后端服务器。声明形态 SHALL 是一个显式布尔字段（`face: true`），不得依赖命名约定推断——face 名由运营声明、服务器名由发布者注册，两者没有共用命名空间，约定无法区分二者。

未携带该声明的引用 SHALL 保持今天的含义（后端服务器，或本地绑定）；本能力 MUST NOT 改变任何既有 pack 的解析结果。

#### Scenario: 声明 face 的引用解析到 face 端点

- **WHEN** 一条 MCP 引用声明了 `face: true` 且该名字对应一个已启用的 registry face
- **THEN** 该引用的连接端点解析为 face 的聚合端点，其工具面为 face 声明的别名集合

#### Scenario: 未声明的引用行为不变

- **WHEN** 一个 pack 的 MCP 引用不携带 face 声明
- **THEN** 它的端点与工具面解析结果与引入本能力前逐字节一致

### Requirement: 同名歧义必须显式选择

当一个名字同时对应一个已启用 face 与一个已注册后端服务器时，引用该名字 SHALL 被要求显式选择其一：声明 `face: true` 选 face，未声明即后端服务器。校验 MUST NOT 静默择一。

若一条引用声明了 `face: true`，而该名字不解析到任何已启用 face，校验 SHALL 拒绝并在报告中指名该名字与「无此 aggregating face」的原因。若一条引用不声明 face、但该名字在 registry 中只存在为 face，校验与安装 SHALL 在报告中如实标注该引用不可解析，MUST NOT 猜成 face。

歧义拒绝 SHALL 发生在发布时。安装一个**已发布**的版本时，一条未声明 face 的同名引用 SHALL 按缺省语义解析为后端服务器并记一条警告——缺省即今天的行为，已发布的版本不得因一个更晚出现的同名 face 而装不上。

#### Scenario: 同名时未声明即判歧义

- **WHEN** registry 中同时存在名为 `X` 的后端服务器与已启用的 `X` face，而一个 pack 引用 `X` 且未声明 `face`
- **THEN** 发布校验拒绝该引用，点名该名字歧义，并给出两种显式声明写法（声明 `face: true` 选聚合面，或保持缺省选后端服务器）

#### Scenario: 声明 face 但无对应 face 时拒绝

- **WHEN** 一条引用声明 `face: true`，而 registry 中没有该名字的已启用 face
- **THEN** 发布校验拒绝并指名该名字，不写入任何安装态

#### Scenario: 只存在 face 时不猜成 face

- **WHEN** 一个名字只以 face 形式存在，而一条引用未声明 `face`
- **THEN** 安装报告把该引用标为不可解析并给出「注册该名字的后端服务器，或在该引用上声明 face」的指引，MUST NOT 写入 face 端点

#### Scenario: 已发布版本的同名引用照常安装

- **WHEN** 一个已发布版本的引用未声明 face，而该名字后来同时出现了一个 face 与一个后端服务器
- **THEN** 安装按缺省语义解析为后端服务器、记一条警告，安装照常完成

### Requirement: 四个解析点对同一引用给出一致的端点与工具面

以下四处 SHALL 经同一个解析结果回答「这条引用连到哪里、暴露哪些工具」：发布时的工具面校验、供给目录的 MCP 卡片与详情、cell 安装时的连接配置、facet CLI 写入编辑器的 MCP 条目。

任何一处 MUST NOT 自行拼接端点或自行推断工具面。当解析结果不可得（registry 不可达、face 未启用、订阅者无对应 group）时，各处 SHALL 一致地报告不可用，MUST NOT 降级为另一种形态的端点。

#### Scenario: 发布闸与安装端点同一对象

- **WHEN** 一个 pack 通过发布校验并随后被订阅者安装
- **THEN** 安装写入的 MCP 端点就是发布校验所用的那个解析结果，且订阅者在该端点上列出的工具面与发布时校验的工具面一致

#### Scenario: 目录卡片不冒充后端服务器

- **WHEN** 供给目录列出一个聚合面
- **THEN** 该卡片标注它是聚合面并给出其成员，名称与描述不取自任何单个后端服务器

### Requirement: face 引用的工具面是该 face 的别名集合

一条对 face 的引用 SHALL 以其别名集合作为工具面判据：声明了 `allowTools` 时，每个名字 MUST 是该 face 的某个别名；`fullSurface` 对 face 引用 SHALL 表示该 face 的全部别名。face 内部的别名到后端工具的映射 SHALL NOT 进入 pack manifest。

#### Scenario: 引用 face 的工具面校验

- **WHEN** 一条 face 引用声明 `allowTools: ["score_document"]`，而该 face 的别名集合包含它
- **THEN** 校验通过，且安装后该 harness 的 `tools/list` 只列出 face 声明的别名，不列出后端全集

#### Scenario: 别名不在 face 时拒绝

- **WHEN** 一条 face 引用声明的工具名不是该 face 的任何别名
- **THEN** 发布校验拒绝并指名该工具与该 face

### Requirement: 引用 face 的 pack 安装到 harness 后工具面收窄可观测

安装一个引用 face 的 pack 后，订阅者 harness 上该 MCP 入口列出的工具集合 SHALL 等于解析结果声明的工具面，MUST NOT 等于后端服务器全集。安装报告 SHALL 如实写明该引用指向的是聚合面。

#### Scenario: 负例自证——后端全集不出现

- **WHEN** 一个 pack 经 face 引用安装到一个 harness，该 face 的后端携带多于 face 别名集合的工具
- **THEN** 在该 harness 里对入口做 `tools/list`，返回的工具数等于 face 别名集合的大小，且不含 face 之外的任何后端工具名

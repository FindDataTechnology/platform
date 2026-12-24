# runtime-profile-tier Specification

## Purpose
运行时配置档（runtime profile tier）：把一个 agent 实际跑起来的形状——组合层插件行、MCP 启动集、工具面、子代理槽位——收敛成**具名、版本化的数据档位**，使 pack/agent/部署三层都能声明"用哪一档"，且档位与 harness 能力面对齐（该 harness 没有的面不能被声明）。档位只允许以**对标准组合的声明式缩减**定义，不开代码分支。

## Requirements

### Requirement: 档位是数据，且只允许声明式缩减

运行时配置档 SHALL 以数据定义（一份档位表 + 每档对标准组合的缩减表），MUST NOT 为每个档位新增代码执行分支。一档 SHALL 由四个正交字段组成：`composition`（参与组合的插件行集）、`toolFace`（内建工具面档）、`mcpStartup`（`core` | `all`，MCP 客户端在 ready 前挂载的子集）、`subagents`（常驻子代理槽位数，0 = 不挂子代理工具行）。

`composition` 与 `toolFace` 的缩减 SHALL 以「禁用/替换既有行」表达，沿用既有的 disable/insert 补丁语法；档位表本身 SHALL 与已安装的运行时版本解耦到"新增一档只改数据"的程度。内置档位 MUST 至少包含 `standard`，且 `standard` 的物化产物 SHALL 与本能力引入前逐字节一致。

#### Scenario: 新档位只改数据

- **WHEN** 维护者新增一个档位
- **THEN** 变更只落在档位数据与缩减表，不含新的执行分支；审阅该档实际裁掉什么只需读那张表

#### Scenario: standard 零变化

- **WHEN** 一个部署未声明任何档位
- **THEN** 其组合、MCP 启动集、工具面与子代理槽位与本能力引入前逐字节一致

#### Scenario: 缩减表是唯一裁量真源

- **WHEN** 某档声明 `subagents: 0`
- **THEN** 该档裁掉的全部工具行 = 缩减表列出的行，且不存在第二处硬编码同一批行名的清单

### Requirement: 档位按 agent → pack → 部署 → 默认 解析

生效档位 SHALL 按固定顺序解析，先命中先生效：agent 级声明 `serving.runtimeProfile` → pack 级默认 → 部署级覆盖（服务配置层） → 内置默认 `standard`。任一层未声明 SHALL 落到下一层，全部未声明 SHALL 等价于 `standard`。无法识别的档位名 SHALL 在写面以结构化错误拒绝，并列出可用档位；MUST NOT 在运行期静默回落到 `standard`。

#### Scenario: agent 级覆盖 pack 级

- **WHEN** pack 默认 `service-minimal`，其中某角色声明 `serving.runtimeProfile: service-reception`
- **THEN** 该角色按 `service-reception` 物化，同包其他角色按 `service-minimal`

#### Scenario: 部署覆盖声明

- **WHEN** pack 与 agent 都声明 `service-minimal`，部署者把该服务配成 `standard`
- **THEN** 生效档位为 `standard`，且读面标明来源是「部署者覆盖」

#### Scenario: 未知档位被拒

- **WHEN** 任一写面提交 `runtimeProfile: "turbo"`
- **THEN** 写入被结构化拒绝并列出可用档位，运行中配置不变

### Requirement: 档位旋钮受 harness 能力面约束

每个 harness 在其执行面记录**它有哪些档位旋钮**（`runtimeKnobs`：composition / toolFace / mcpStartup / subagents 的子集）。一个档位在被某 harness 执行时，只会作用于该 harness 声明拥有的旋钮；该 harness 不拥有的旋钮 SHALL 被忽略且**在物化时以一条 warning 点名**，MUST NOT 静默丢弃。

声明了"执行该 harness 时不存在该旋钮"的档位 SHALL 在发布/部署门被结构化拒绝（错误形状与既有的"仅有安装面、无执行面"拒绝同族），MUST NOT 让同一个档位名在不同 harness 上含义不同而无声。

#### Scenario: ACP harness 上没有组合旋钮

- **WHEN** 一个角色声明 `runtimeProfile: service-minimal`（其 composition 缩减对 dsh 生效）且以 ACP harness 部署
- **THEN** 组合旋钮被忽略并在物化 warning 中逐项点名，MCP 与模型面照常落实

#### Scenario: 不存在的面被发布门拒

- **WHEN** pack 对一个仅提供 model+MCP 旋钮的 harness 声明一个需要 `subagents` 槽位的档位
- **THEN** 发布门结构化拒绝并指明缺哪个旋钮

### Requirement: MCP 启动集与子代理槽位由档位落实到运行时

当档位声明 `mcpStartup: core` 时，运行时 SHALL 在就绪前只挂载核心 MCP 服务子集、其余在就绪后热插拔；核心子集 SHALL 由档位数据或部署配置给出单一来源，MUST NOT 由第二处硬编码清单决定。当档位声明 `subagents: N` 时，运行时的子代理并发槽位 SHALL 为 N；`subagents: 0` 时子代理工具行 SHALL 不进入工具面。

槽位与启动集 SHALL 随该 agent 的运行时一起物化（换档 = 组合变更，走既有的重组/重启路径），MUST NOT 需要第二套生效机制。

#### Scenario: core 启动集缩短就绪时间

- **WHEN** 一个档位声明 `mcpStartup: core` 且该部署有超过核心集的 MCP 服务
- **THEN** 就绪在核心集挂载后发生，其余服务在就绪后完成挂载，且就绪分段计量可读出这一差别

#### Scenario: 槽位为 0 即无子代理工具

- **WHEN** 一个档位声明 `subagents: 0`
- **THEN** 该 agent 的可见工具面不含任何子代理派发/控制工具

### Requirement: 档位的资源收益必须先测后写

档位的资源收益 SHALL 在真实运行时上以同一 agent 的对照测量确立（同一 pack/agent/模型，`standard` 与目标档位各一次：进程 RSS、就绪耗时、MCP 服务数），测量证据 SHALL 记录在案。缺乏该对照证据时，档位 MUST NOT 被描述为"降低内存占用"，其收益相关判据不得进入验收。

#### Scenario: 无对照证据不得宣称收益

- **WHEN** 某档位未取得同 agent 的对照测量
- **THEN** 任何文档/发布说明不得为该档位标注内存或启动收益数字

#### Scenario: 对照测量留存

- **WHEN** 一个档位完成真机对照测量
- **THEN** 证据记录含两次运行的 RSS、就绪分段耗时与服务数，且指向可复跑的命令

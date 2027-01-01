# shared-agent-workspace Specification

## Purpose
TBD - created by archiving change surface-shared-workspace-across-entries. Update Purpose after archive.

## Requirements

### Requirement: 盘地址是工作区宿主的统一抽象

一个共享工作区 SHALL 以一个**盘地址**标识其宿主：

- 本机路径（如 `/Users/me/proj`）——盘在本机，认领由本地 `fd-workspace` 原子裁决；
- 自托管主机地址（如 `user-host:port`）——盘在用户控制的主机，认领经该主机的 HTTP 服务裁决；
- 平台托管卷地址（如 `ws://<platform>/<id>`）——盘在平台，认领经平台服务（可按萬星计量）。

无论哪种地址，认领 SHALL 由同一份核心协议经该地址的宿主裁决；地址类型只改变"认领打到哪、谁付费、离不离线"，MUST NOT 改变认领语义（原子、TTL、三态、过期可夺）。系统 SHALL NOT 让用户选择"架构形态"，只让其指定盘地址。

#### Scenario: 三种地址同一语义

- **WHEN** 两个 agent 对同一单元认领，无论盘地址是本地路径、自托管主机还是平台卷
- **THEN** 恰好一个成功、一个被拒，行为与地址类型无关

#### Scenario: 用户只填地址

- **WHEN** 用户创建工作区
- **THEN** 用户提供/选择盘地址与成员列表，系统据地址自动路由认领，不要求用户选择架构

### Requirement: cell 生命周期迁移释放认领

工作区成员的运行时单元（cell）在其生命周期迁移中 SHALL 维持认领不泄漏：

- cell 转为 `suspended`、`unbound`，或以 `ephemeral` 居住策略到期销毁时，SHALL 释放它持有的工作单元认领；
- `on_demand` cell 进入静默沉睡 MAY 不立即释放，其认领 SHALL 靠租约 TTL 到期自然可被他人夺取；
- cell 重新绑定时 SHALL 重新认领（不得假定旧认领仍在）。

认领的释放 MUST NOT 删除工作区数据——释放只撤锁，不动盘。

#### Scenario: 到期 cell 不泄漏锁

- **WHEN** 一个持有某单元认领的 `ephemeral` cell 到期销毁
- **THEN** 该单元认领被释放，其他成员可立即认领，且工作区数据完好无损

#### Scenario: 沉睡 cell 的锁靠 TTL 过期

- **WHEN** 一个 `on_demand` cell 进入静默沉睡且停止续期
- **THEN** 其持有的认领在租约到期后可被他人夺取，不永久锁死该单元

### Requirement: 共享工作区盘是唯一权威事实源

一个共享工作区 SHALL 有一个权威目录，承载项目文件与事实树。所有参与的成员对同一工作区的读取 MUST 落到该权威目录，MUST NOT 依赖各成员本地副本的合并。

#### Scenario: 两名成员读到同一事实

- **WHEN** 两个成员（无论跨 runner 还是跨机器）读取同一工作区的同一事实
- **THEN** 两者读到同一份内容，不存在"某成员本地和另一成员不一致"的情形

#### Scenario: 一次写入对全体可见

- **WHEN** 一个成员在工作区内写入或修改一个文件
- **THEN** 其他成员在同一权威目录立即可见，无需同步步骤

### Requirement: 写入以认领租约为前提

成员在修改某个工作单元前 SHALL 取得该单元的认领。认领的原子裁决 MUST 由工作区宿主本地的原子操作保证（如原子创建目录），MUST NOT 依赖网络文件系统的跨客户端锁。认领动作 MUST 落在宿主本地执行，无论发起者位于何处（本地或经平台代理）。

认领 SHALL 携带持有者标识与开始时刻，并在持有期间以有界间隔续期心跳；租约上限 MUST 大于心跳间隔若干倍。租约到期未续期 SHALL 判为可夺取，MUST NOT 永久锁死该单元。读面 SHALL 能区分**在跑**、**疑似停滞**、**已死**三种状态。

#### Scenario: 并发认领只有一个成功

- **WHEN** 两个成员在同一时刻认领同一工作单元
- **THEN** 恰好一个成功，另一个得到明确的"已被认领"拒绝，双方都不会在未获认领时开始改动

#### Scenario: 持有者失联后自动可夺

- **WHEN** 持有某单元的成员崩溃或失联、停止续期心跳、且租约到期
- **THEN** 另一成员可以夺取该单元并继续，不因一个死会话被永久阻塞

#### Scenario: 跨机器的认领由宿主本地裁决

- **WHEN** 一名位于远端、无法可靠使用网络文件系统锁的成员认领某单元
- **THEN** 认领仍由宿主本地原子操作裁决，结果与就地成员一致

### Requirement: 工作区按所有者隔离

一个共享工作区 SHALL 属于单一所有者（用户、团队或部署者）。不同所有者的工作区 MUST NOT 互相看到对方的盘或认领。

#### Scenario: 跨工作区互不可见

- **WHEN** 两个不同所有者的共享工作区同时存在
- **THEN** 任一方的成员都看不到、也认领不到对方工作区的盘或单元

### Requirement: 共享模型网关

宿主 SHALL 能经其**网络可达地址**暴露模型端点，使各成员以同一 base 地址与身份接入，而不要求每个成员各自配置本机私有的模型端点。转发 SHALL 对上游协议透明（不同 harness 的协议经各自端口/约定接入）。

#### Scenario: 远端成员经统一入口取模型

- **WHEN** 一名成员所在机器无法到达宿主的本机模型端点，但能到达宿主的网络地址
- **THEN** 该成员经宿主的共享模型网关取得模型响应，使用与其他成员一致的 base 地址

### Requirement: 工作区快照与恢复

工作区 SHALL 支持快照到外部对象存储，并 SHALL 保持源码的版本控制远端作为第二条独立恢复路径。宿主不可用时 MUST 能从任一或两条路径在新宿主重建工作区，且恢复后 MUST NOT 残留陈旧认领。

#### Scenario: 宿主失效后重建

- **WHEN** 承载工作区的主机不可用
- **THEN** 可从版本控制远端或对象存储快照把工作区重建到新主机，事实与源码不丢

#### Scenario: 恢复后无陈旧认领

- **WHEN** 工作区在新主机从快照恢复
- **THEN** 早于恢复时刻的陈旧认领按租约规则处理，不造成永久锁死

### Requirement: 舰队级共享盘声明在运行域同形可读

共享工作区的舰队级声明（`{root, members}`）SHALL 在运行域具备同形存储（`fleets.workspace`）与读面透传，MUST NOT 只停在供给域的库里而无宿主可消费。读回的 `workspace` SHALL 与声明同形——`root` 原样、`members` 不丢，MUST NOT 凭空补 `tenant`/`unit`（那是组合期派生，不是声明的一部分）。

#### Scenario: 声明落到运行域且读回同形

- **WHEN** 一支舰队声明 `workspace = {root, members}`
- **THEN** 运行域读回的 `workspace.root` 与声明一致、`members` 保留，且未被声明时读面不凭空补出 `tenant`/`unit`

#### Scenario: 从未声明的旧行读回 null

- **WHEN** 一支早于本要求创建的舰队被读回
- **THEN** 其 `workspace` 为 `null`，MUST NOT 发明一个空的 `{}` 让下游把它当成声明

### Requirement: 舰队声明必须被组合环消费为共享盘参数

运行域在组合某舰队成员的部署描述符时 SHALL 把舰队声明合成 `descriptor.workspace.shared = {root, tenant, unit}`，使组合的 sharedWorkspace 分支真正被驱动；MUST NOT 要求部署者再逐 agent 声明一遍。agent 级 `serving.workspace.shared` 与舰队级同时声明且不一致时，agent 级（更具体）SHALL 胜，组合记录 SHALL 标注 `workspaceSource`，MUST NOT 静默二选一。

#### Scenario: 舰队声明驱动运行时落盘

- **WHEN** 一支舰队声明 workspace root，其成员经 from-template 铸队（无 agent 级声明）
- **THEN** 组合的 `descriptor.workspace.shared.root` 等于声明盘根，材料化 dataDir 落在该盘

#### Scenario: agent 级覆盖胜且留痕

- **WHEN** agent 级与舰队级声明同时存在且不一致
- **THEN** `descriptor.workspace.shared` 取 agent 级值，且 `workspaceSource` 为 "agent"

#### Scenario: agent 单独声明照旧生效

- **WHEN** 舰队未声明 `workspace`，而某成员自带 agent 级 `serving.workspace.shared`
- **THEN** 该成员的共享盘照旧由 agent 级声明驱动，行为与本要求引入前一致

#### Scenario: 未声明不改变行为

- **WHEN** 舰队没有声明 workspace
- **THEN** 组合与运行时行为与引入本要求前一致，不产生空的 `workspace.shared`

### Requirement: cell 停机释放的是由盘根派生的认领键

共享盘认领键 MUST 是由盘根派生的 unit（`deriveSharedWorkspaceUnit(root)`），描述符里手写的 unit 标签 MUST NOT 成为第二把锁；验证「停机释放认领」的用例 MUST 用同一个派生键去探测，否则断言的对象不是 runner 真正持有的锁。

#### Scenario: spawn 后派生键被占、stopAll 后释放且数据不丢

- **GIVEN** 真实 `fd-workspace-mcp` 服务（`PYTHONPATH` 指向该仓）与一个声明了共享盘的描述符（字面 `unit: "u-d5"`）
- **WHEN** `PYTHONPATH=… node --test --test-concurrency=1 agent-runner/test/shared-claim-lifecycle.test.mjs`
- **THEN** 退出 0：spawn 后 outsider 认领派生键得 409；`stopAll()` 后再认领得 200；写入共享盘的文件 byte-for-byte 存活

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

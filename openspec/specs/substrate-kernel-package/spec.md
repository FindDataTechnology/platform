# substrate-kernel-package Specification

## Purpose
TBD - created by archiving change facet-work-route. Update Purpose after archive.

## Requirements

### Requirement: 内核 SHALL 以一个公开包分发

内核 SHALL 作为单一公开 npm 包 `@finddatatechnology/facet-kernel` 分发，导出五路由接口与本地运行时入口：harness 路由（adapter 契约 + 适配器注册）、能力路由（pack 格式解析/绑定）、记忆路由（可移植状态客户端面）、经济路由（可插 provider 的开放接口）、工作路由（任务/节奏引擎 + 可注入时钟）。该包 SHALL 可在无任何宿主、无壹座、无网络的条件下被安装与加载；加载 MUST NOT 启动时钟，只有调用本地运行时入口或显式 `tick` 才推进。

#### Scenario: 无宿主无网络可加载

- **WHEN** 在断网机器上安装 `@finddatatechnology/facet-kernel` 并加载
- **THEN** 五路由接口可列举，不因缺宿主或网络而失败

#### Scenario: 加载不启动时钟

- **WHEN** 安装后仅 import 包而不调用本地运行时入口
- **THEN** 没有任何任务被触发，也没有定时器或后台循环

#### Scenario: 负例——依赖私有仓即未达成分发

- **WHEN** 包加载需要私有 `paas/` 仓的运行时文件或私有 registry 认证
- **THEN** 判定为未真正公开分发

### Requirement: 宿主 SHALL 消费发布物而非自带副本

壹座、萬星与任一第三方 harness SHALL 通过依赖该公开包来获得内核能力，SHALL NOT 各自维护一份内核实现的私有副本。宿主的私有概念（进程模型、会话、home 布局）SHALL 只出现在宿主自己的适配中，不进内核包。

宿主 MAY 以显式 `local-source` 声明把仓内副本立为真源，前提是：消费点文件 import 该副本（而非把同一实现再写一遍），且副本与最近一次发布的内容对拍通过或差异被逐条登记。声明 MUST 是数据文件，MUST NOT 只是文档段落。

#### Scenario: 单一来源

- **WHEN** 审查 壹座/萬星 的内核相关依赖
- **THEN** 两者都指向同一公开包版本，或都指向同一份被声明为真源的副本，而非各自的私有实现

#### Scenario: 负例——内核实现被复制进宿主即违约

- **WHEN** 宿主内有内核五路由的重复实现且未 import 公开包
- **THEN** 判定为副本分叉，须改为消费发布物

#### Scenario: 负例——声明了真源但仍各写一份

- **WHEN** 宿主声明某副本为真源，但宿主消费点 import 的是另一份同语义实现
- **THEN** 判定违反「消费而不复制」，点名声明文件与实际 import 的文件

### Requirement: 包只含开核、不含收费面

公开包 SHALL 只包含开核部分：协议、本地运行时、记忆格式、pack 格式、adapter 契约，以及**单机**的工作路由引擎（任务/节奏/租约的本地实现）。SHALL NOT 包含托管执行、多机服务、跨机调度与撮合、语料/数据卷/策展、词元模型路由实现、市场撮合等收费面的实现或数据。

#### Scenario: 收费面不随包发布

- **WHEN** 检查发布包的产物
- **THEN** 其中没有托管编排、多机调度、语料实体或词元路由私钥/实现

#### Scenario: 本地排期属开核

- **WHEN** 用户离线安装公开包并声明一条到点触发的 tool 任务
- **THEN** 该任务能在本机被执行，不需要任何收费服务的授权或连接

#### Scenario: 负例——付费实现进包即违约

- **WHEN** 包内含仅在收费服务中可用的实现或数据
- **THEN** 判定违反开闭边界，须剥离

### Requirement: 用发布物重跑参考验收链

内核「以公开包分发」SHALL 以一条真机验收为判据：在一台无壹座机器上，从公开 registry 安装 `@finddatatechnology/facet-kernel`，装一个官方 pack 进第三方 harness，跑一回合经经济路由、记忆读写用户根，并验证开核离线可运行；同一台机器上还 SHALL 声明一条节奏、到点触发一条 tool 任务、落一行统一账并可读回。随后挂上壹座消费同一内核，证明同一调度空间无双触发。五路由全由发布物提供，而非私有副本。

#### Scenario: 发布物端到端成立

- **WHEN** 用发布版本重跑 S1–S7（装 pack→回合→经济路由→记忆→断网→声明节奏并触发 tool 任务→账本读回）
- **THEN** 全段成立，且链上所用内核来自公开包

#### Scenario: 挂上壹座无双触发

- **WHEN** 同一机器随后安装壹座并由其消费内核
- **THEN** 同一条排期在同一触发窗口只触发一次，没有第二个时钟

#### Scenario: 负例——用私有副本跑通不算数

- **WHEN** S1–S7 通过但内核来自私有仓副本而非公开包
- **THEN** 判定未满足「以公开包分发」的验收

# kernel-host-consumption (delta)

## MODIFIED Requirements

### Requirement: 消费判据区分依赖、本地真源与自写

体检 SHALL 把宿主对每条路由的消费形态归为三类之一：`published`（依赖 npm 发布包并 import）、`local-source`（显式声明仓内副本为真源，且消费点 import 该副本）、`own-implementation`（宿主自己实现，未 import 任何内核来源）。前两类 MAY 通过，第三类 MUST 判红。

判定 MUST 来自对消费点文件的静态解析（import 说明符指向哪里），MUST NOT 来自注释、字符串或包名在文中出现。仅出现包名而 import 指向宿主任意模块 SHALL 记为 `own-implementation`。

`economic` 路由的宿主实现形态 SHALL 是**注入式消费**：宿主把自身的凭证解析实现包装为内核 `createEconomicRoute({ provider })` 接受的 provider 对象（`resolve(request)` / `meter(usage, scope)`），且该适配模块 MUST import 内核的 economic 实现文件；宿主自持的第二份路由语义（导出与内核 `createEconomicRoute` 等价且未 import 内核）仍判 `own-implementation`。

#### Scenario: 注释提到包名不算消费

- **WHEN** 某文件的 import 指向宿主自有模块，只在注释里写了内核包名
- **THEN** 该路由的消费形态记为 `own-implementation`，体检判红

#### Scenario: local-source 需两边一致

- **WHEN** 宿主声明某副本为真源
- **THEN** 该副本与最近一次发布的同名文件内容一致（或明确记录允许的差异清单），否则判红

#### Scenario: published 需依赖声明

- **WHEN** 某路由的消费形态记为 `published`
- **THEN** 宿主依赖清单里存在该包，且 import 说明符解析到该包而不是相对路径

#### Scenario: economic 路由经 provider 注入判绿

- **WHEN** 宿主的 economic 实现体（凭证级联）被包装成 provider 对象，且适配模块静态 import 内核 economic 实现文件
- **THEN** 该路由的消费形态记为 `local-source`，不因实现体位于宿主仓内而判红

#### Scenario: 第二份等价路由仍判红

- **WHEN** 宿主另有一份导出与内核 `createEconomicRoute` 等价的实现且零 import 内核
- **THEN** 仍判 `own-implementation` 红，点名两个文件

## ADDED Requirements

### Requirement: 消费闸在 CI 对真树执行

逐路由消费形态检查（`check-kernel-consumption.mjs`）SHALL 在发布 CI 对真实仓库树执行，与内核版本漂移检查同一阶段；fixture 单测 SHALL NOT 被当作该判据的替代——fixture 绿而真树红 SHALL 阻断发布门。

#### Scenario: 真树 own-implementation 阻断 CI

- **WHEN** `source-of-truth.json` 中任一业务路由为 `own-implementation`，或声明与真实 import 不符
- **THEN** CI 的该项以非零退出，发布门不通过

#### Scenario: 仅 fixture 测试不算数

- **WHEN** `test/check-kernel-consumption.test.mjs` 全绿但 CI 未运行真树检查
- **THEN** 该判据视为未触达，审查 SHALL 判为缺口

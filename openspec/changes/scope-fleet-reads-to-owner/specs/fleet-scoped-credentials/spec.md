# Spec Delta — fleet-scoped-credentials

## ADDED Requirements

### Requirement: 舰队维度集合按 owner 收窄

任何按舰队维度返回集合的读面（凭据、成员聚合、就绪检查、可引判例计数等）SHALL 只返回**调用者身份解析出的 owner** 名下舰队的数据。owner MUST 来自身份解析（会话用户或服务态通道命名的 owner），MUST NOT 由"路径里那支舰队归谁"替代。

#### Scenario: 凭据列表不跨 owner

- **WHEN** 用户 A 拥有舰队 A1，用户 B 拥有舰队 B1，A 读取 A1 的凭据列表
- **THEN** 响应只含 A1（及 A 名下其它舰队）的凭据条目，不含 B1 的任何条目

#### Scenario: 服务态通道同样收窄

- **WHEN** 服务通道代某 owner 读取凭据
- **THEN** 只返回该 owner 名下舰队的数据

#### Scenario: 无 fleetId 的聚合按 owner

- **WHEN** 调用就绪检查且未指定 fleetId
- **THEN** 聚合只在调用者名下舰队上进行，跨 owner 的审计岗/一致性/判例计数不出现

### Requirement: 路径鉴权不等于数据授权

一个读面若先用路径参数校验了某支舰队的归属，MUST NOT 据此直接返回全库集合。返回哪些数据 SHALL 由"调用者是谁"决定，而不是由"调用者能访问路径里的哪一个对象"决定。

#### Scenario: 能访问一支不等于能看全部

- **WHEN** 用户只拥有一支舰队，调用只读面
- **THEN** 他为自己的那支舰队能通过鉴权，但响应里不出现他名下之外的数据

#### Scenario: 越权路径仍被拒

- **WHEN** A 用 B 的舰队 id 调同一读面
- **THEN** 仍返回 403/404（既有语义不变）

### Requirement: 跨 owner 交叉测试必须存在

每个按舰队维度返回集合的读面 SHALL 有一条测试：构造两个不同 owner 各持一支舰队，断言其中一方读取时响应不含另一方的条目。缺此测试的读面 SHALL 视为未被覆盖。

#### Scenario: 交叉测试覆盖

- **WHEN** 读面交付
- **THEN** 存在两 owner 交叉用例，且去掉收窄即红

#### Scenario: 单 owner 部署不豁免

- **WHEN** 某部署当前只有单 owner
- **THEN** 收窄与交叉测试仍必须存在（部署形态不是数据边界）
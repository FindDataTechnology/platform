# Spec Delta — fleet-owner-surface

## ADDED Requirements

### Requirement: 总览坞按 owner 收窄

集群总览坞中按舰队维度取集合的读数（成员聚合、就绪检查、可引判例计数等）SHALL 只呈现**调用者身份解析出的 owner** 名下舰队的数据。owner MUST 来自身份解析，MUST NOT 由路径里那支舰队的归属推导。

#### Scenario: 无 fleetId 的聚合不跨 owner

- **WHEN** 用户 A 与用户 B 各持一支舰队，A 打开总览坞且未指定 fleetId
- **THEN** 聚合读数只含 A 名下舰队，不出现 B 的舰队或其计数

#### Scenario: 能访问一支不等于能看全部

- **WHEN** A 用 B 的舰队 id 调总览坞读面
- **THEN** 请求按既有鉴权被拒；即便 A 能访问路径里的某一支，响应也不含其名下之外的集合

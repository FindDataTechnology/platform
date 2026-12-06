# serve-fleet-bridge-run-snapshot — Spec Delta

## ADDED Requirements

### Requirement: 按 (owner, packId) 解析舰队的运行快照端点

运行域 SHALL 提供 `GET /api/fleet-bridge/run?owner=&packId=` 服务通道端点，与既有 `GET /api/fleet-bridge/stream` 成对：同一 `x-facet-token` 时序鉴权、同一个 `findFleetByTemplate(packId, owner)` 解析、同一套失败分类。成功返回 `{ linked: true, fleetId }`；没有读者消费运行摘要时 `run` SHALL 为 `null`，MUST NOT 编造内容。

该端点 SHALL 同时出现在网关服务门允许清单与 cell 服务通道放行清单中；任一缺失都视为端点不可达。

#### Scenario: 端点真实存在

- **WHEN** 以正确服务令牌请求 `/api/fleet-bridge/run?owner=…&packId=…` 且该舰队存在
- **THEN** 返回 200 与 `{ linked: true, fleetId }`，MUST NOT 落到「路由不存在」的 404

#### Scenario: 与流共用鉴权与解析

- **WHEN** 令牌缺失或错误
- **THEN** `/run` 与 `/stream` 都返回 401 `fleet_bridge_unauthorized`，判定来自同一条 `authorized()`

#### Scenario: 无舰队如实分类

- **WHEN** 该 `(owner, packId)` 在运行域没有对应舰队
- **THEN** 返回 404 `no_run_domain_fleet`，供给域呈现「无运行域舰队」而不是运行中

#### Scenario: 解析后写操作前置成立

- **WHEN** 供给域用生产 client 对真实存在的 `(owner, packId)` 解析舰队 id 并发起拍板作答或启停
- **THEN** 解析拿到真 fleetId，MUST NOT 停在 `no_run_domain_fleet`

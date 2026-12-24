# Spec: facet-gateway-catalog

## ADDED Requirements

### Requirement: 网关目录源投影（同形）

`projectGatewayServers(servers, {gatewayUrl})` SHALL 把 `enabled !== false` 的网关 server 行投影为
catalog mcp 物种：字段集 MUST 等于 `MCP_SPECIES_FIELDS`（18 键，走 `speciesEntry`），`origin` MUST 为
`"gateway"`，`configTemplate.url` MUST 为 `<gatewayUrl>/mcp/<name>`（去尾斜杠、名字 url-encode），
`deployment` MUST 为 `http → "remote"`、`stdio → "local"`、其它 `null`；`enabled:false` 或缺 `name` 的行 MUST 跳过。

#### Scenario: enabled server 投影为 18 键 gateway 条目

- **WHEN** 传入 http 与 stdio 各一个 enabled server 及 gatewayUrl
- **THEN** 条目键集等于 `MCP_SPECIES_FIELDS`（18 键），`origin` 为 `gateway`，端点分别为 `<gatewayUrl>/mcp/<name>`（尾斜杠去掉、名字 encodeURIComponent）；`deployment` http→remote、stdio→local

#### Scenario: disabled 与坏行跳过

- **WHEN** server 行 `enabled:false`、缺 `name` 或形状不合法
- **THEN** 该行不产出条目，其余合法行照常投影

### Requirement: last-good 目录源

`createGatewayCatalogSource({gatewayUrl, token, fetchImpl, ttlMs, now})`：
- 未配置 `gatewayUrl` ⇒ `status:"skipped"`，`refresh()` MUST NOT 发起请求；
- `refresh()` 成功且条目 >0 ⇒ `status:"ok"`、`count` 为条目数；带 `token` 时请求头 MUST 为 `Authorization: Bearer <token>`；
- 成功但 0 条 ⇒ `status:"unavailable"` + reason（空目录不算成功）；
- 失败 ⇒ `status:"unavailable"` + reason，条目 MUST 保留上一次成功的（last-good，不清空）；
- `ensureFresh()` 仅在超过 `ttlMs` 时触发刷新，ttl 内不重复拉。

#### Scenario: 成功拉取且带 token

- **WHEN** 配了 gatewayUrl 与 token，`/api/servers` 返回非空 enabled server 列表
- **THEN** `status:"ok"`、`count` 等于条目数，请求头带 `Authorization: Bearer <token>`

#### Scenario: 空目录与失败保留 last-good

- **WHEN** `refresh()` 拿到 0 条，或请求抛错
- **THEN** `status:"unavailable"` 并带 reason；此前成功拉到的条目仍可读到（不清空）

#### Scenario: 未配置零请求 / ttl 内不重复拉

- **WHEN** 未配 gatewayUrl 调 `refresh()`，或 ttl 内重复调 `ensureFresh()`
- **THEN** 前者返回 `skipped` 且 fetch 调用 0 次；后者不触发第二次请求

### Requirement: facet 接线

`facet/index.js`：当 `REGISTRY_URL`/`MARKET_REGISTRY_URL` 未设且设了 `FD_GATEWAY_URL` 时，
`localCatalogEnv.registryUrl` 取网关地址、`remoteSourceId:"gateway"`、`remoteEntriesFn` 读网关源 last-good；
`/api/mcp-catalog-sources` MUST 带 `gatewayConfigured: true`。未设 `FD_GATEWAY_URL` 时行为与现状逐字节一致
（零依赖探针仍 exit 0）。

#### Scenario: 网关模式来源报告

- **WHEN** `FD_GATEWAY_URL` 配了且 `/api/servers` 有 1 个 enabled server
- **THEN** `report.sources.gateway.state === "ok"`，`sources.registry` 不存在，条目含该 server，端点 `<url>/mcp/<name>`，本地独有条目仍并入
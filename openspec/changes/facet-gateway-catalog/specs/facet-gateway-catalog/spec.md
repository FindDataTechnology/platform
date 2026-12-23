# Spec: facet-gateway-catalog

## Requirement: 网关目录源投影（同形）

`projectGatewayServers(servers, {gatewayUrl})` SHALL 把 `enabled !== false` 的网关 server 行投影为
catalog mcp 物种：字段集 MUST 等于 `MCP_SPECIES_FIELDS`（18 键，走 `speciesEntry`），`origin` MUST 为
`"gateway"`，`configTemplate.url` MUST 为 `<gatewayUrl>/mcp/<name>`（去尾斜杠、名字 url-encode），
`deployment` MUST 为 `http → "remote"`、`stdio → "local"`、其它 `null`；`enabled:false` 或缺 `name` 的行 MUST 跳过。

## Requirement: last-good 目录源

`createGatewayCatalogSource({gatewayUrl, token, fetchImpl, ttlMs, now})`：
- 未配置 `gatewayUrl` ⇒ `status:"skipped"`，`refresh()` MUST NOT 发起请求；
- `refresh()` 成功且条目 >0 ⇒ `status:"ok"`、`count` 为条目数；带 `token` 时请求头 MUST 为 `Authorization: Bearer <token>`；
- 成功但 0 条 ⇒ `status:"unavailable"` + reason（空目录不算成功）；
- 失败 ⇒ `status:"unavailable"` + reason，条目 MUST 保留上一次成功的（last-good，不清空）；
- `ensureFresh()` 仅在超过 `ttlMs` 时触发刷新，ttl 内不重复拉。

## Requirement: facet 接线

`facet/index.js`：当 `REGISTRY_URL`/`MARKET_REGISTRY_URL` 未设且设了 `FD_GATEWAY_URL` 时，
`localCatalogEnv.registryUrl` 取网关地址、`remoteSourceId:"gateway"`、`remoteEntriesFn` 读网关源 last-good；
`/api/mcp-catalog-sources` MUST 带 `gatewayConfigured: true`。未设 `FD_GATEWAY_URL` 时行为与现状逐字节一致
（零依赖探针仍 exit 0）。

#### Scenario: 网关模式来源报告

- **WHEN** `FD_GATEWAY_URL` 配了且 `/api/servers` 有 1 个 enabled server
- **THEN** `report.sources.gateway.state === "ok"`，`sources.registry` 不存在，条目含该 server，端点 `<url>/mcp/<name>`

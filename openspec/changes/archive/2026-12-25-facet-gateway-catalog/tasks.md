# Tasks: facet-gateway-catalog

- [x] 1.1 `facet/mcp-catalog-local.js`：导出 `speciesEntry`；`createLocalMcpCatalogSource` 加 `remoteSourceId`；`composeCatalogSources` 远程层键跟随 id
- [x] 1.2 `facet/gateway-catalog.js`：`gatewayServerEndpoint` / `projectGatewayServers` / `createGatewayCatalogSource`（last-good + ttl）
- [x] 1.3 `facet/index.js`：`FD_GATEWAY_URL` 接线（`REGISTRY_URL` 优先）、30s 刷新、`gatewayConfigured`
- [x] 1.4 `facet/gateway-catalog.test.mjs` 8 条（投影同形 / enabled 过滤 / stdio local / skipped 零请求 / ok+token / 空目录 unavailable / last-good / ttl / 接线）
  - **verify**: `node --test facet/gateway-catalog.test.mjs` → 8 pass
  - **verify**: `node --test facet/mcp-catalog-local.test.mjs` → 31 pass（既有不回归）
- [x] 1.5 真网关冒烟：`fd-mcp-gateway serve --port 7391` → `createGatewayCatalogSource({gatewayUrl:"http://127.0.0.1:7391"})` → `status:"ok"`，`local-echo` 条目 18 键、端点 `http://127.0.0.1:7391/mcp/local-echo`、`deployment:"local"`

---
stories: [us-unified-capability-gateway]
lane: deep
---

# Proposal: facet-gateway-catalog — facet 目录面的远程层可接自有网关 fd-mcp-gateway

## Stories

- us-unified-capability-gateway

## Why

registry（fd-mcp-registry）是为人造的多库控制台，用户本地起不了；自有的本地优先 MCP 网关
`fd-mcp-gateway`（单 Node 进程 + 单 PG database，`/api/servers`、`/api/skills`、`/api/contracts`、
`/api/bundles`）才是本地与云端同码同命令的统一平台。facet 的 MCP 目录面（本地优先组合源的
第 ③ 层「远程」）今天只能读 registry-bridge 的快照（`REGISTRY_URL`）。要让用户本地起网关时
facet 就能看见网关目录，需要一个新的远程来源。

## What Changes

- 新增 `facet/gateway-catalog.js`：`projectGatewayServers`（网关 `/api/servers` 行 → catalog mcp 物种
  18 键，走 `speciesEntry` 唯一出口；`origin:"gateway"`；端点 `<gatewayUrl>/mcp/<name>`）+
  `createGatewayCatalogSource`（异步 refresh + 同步读缓存，last-good，ttl 30s，空目录算 unavailable，
  未配置不请求）。
- `facet/mcp-catalog-local.js`：导出 `speciesEntry`；`createLocalMcpCatalogSource` 增 `remoteSourceId`
  （默认 `registry`），`composeCatalogSources` 的远程层键跟随来源 id（`gateway` 模式下是
  `sources.gateway`，不出现 `sources.registry`）。
- `facet/index.js`：设 `FD_GATEWAY_URL`（可选 `FD_GATEWAY_TOKEN`）且未设 `REGISTRY_URL` 时，
  远程层接网关（`remoteSourceId:"gateway"`），每 30s 刷新；`/api/mcp-catalog-sources` 多
  `gatewayConfigured` 字段。两者都设时 registry 仍是老大（切换要显式）。

## Non-goals

- 不改 facet 的 MCP 运行时连接（mcp.json 里仍可直接连网关的 `/mcp` 聚合端点，那是运维配置）。
- 不传 skills/contracts/bundles 进 MCP 目录（它们是 skill/契约面，不是 mcp 物种）。

## Capabilities

### New Capabilities

- `facet-gateway-catalog`：facet MCP 目录远程层接 fd-mcp-gateway 的投影/目录源/接线契约（18 键同形、
  last-good、ttl、source id 跟随、registry 优先）。

### Modified Capabilities

（无 —— 未设 `FD_GATEWAY_URL` 时行为与现状逐字节一致。）

## Impact

- 代码：`facet/gateway-catalog.js`、`facet/gateway-catalog.test.mjs`（8 pass）、`facet/mcp-catalog-local.js`、
  `facet/index.js`。
- 交付提交：409b260a78（cherry-pick 自 `drive/facet-gateway-catalog` 829f19cc86）。
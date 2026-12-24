# Design: facet-gateway-catalog

## D1 远程层来源可换 id，不复制一套组合器

facet 的 MCP 目录面是「本地优先组合源」：本地条目 + 远程层（原 `registry`）。网关取代 registry 后，
远程层的**形状不变**，变的只是来源名与端点。所以不改 `composeCatalogSources` 的算法，只把远程层
键从硬编码 `registry` 改为跟随 `remoteSourceId`（默认仍 `registry`）：

- `createLocalMcpCatalogSource({..., remoteSourceId})`，默认 `"registry"`；
- `composeCatalogSources` 的远程层键 = `remoteSourceId`（`gateway` 模式下 `sources.registry` 不出现）。

这样双来源并存时语义显式可判（`sources.gateway.state` / `sources.registry.state`），且未配置网关时
与原行为逐字节一致。

## D2 投影走 `speciesEntry` 唯一出口（18 键）

网关 `/api/servers` 行与 catalog mcp 物种不是同一形状。投影不放宽物种字段集：`projectGatewayServers`
必须经 `speciesEntry` 出 18 键条目（`origin:"gateway"`），字段多了/少了都算投影 bug（测试断言键集
等于 `MCP_SPECIES_FIELDS`）。

- 端点：`<gatewayUrl>/mcp/<name>`（去尾斜杠 + `encodeURIComponent(name)`），对应网关单 server 直通端点；
- `deployment`：`http → "remote"`、`stdio → "local"`、其余 `null`；
- `enabled:false` 或缺 `name` 的行跳过（网关目录行可能是被停用的）。

## D3 last-good 目录源：空目录不算成功、未配置零请求

网关可能未起（本地用户还没开网关）或短暂不可达。目录源不能因此把目录清空，也不能每读一次就打网关：

- 未配置 `gatewayUrl` ⇒ `status:"skipped"`，`refresh()` 不发请求；
- 成功且条目 >0 ⇒ `status:"ok"` + `count`；带 `token` 时 `Authorization: Bearer <token>`；
- 成功但 0 条 ⇒ `status:"unavailable"` + reason（空目录不算成功，避免把「网关没数据」装成「目录空」）；
- 失败 ⇒ `status:"unavailable"` + reason，条目保留上一次成功（last-good）；
- `ensureFresh()` 只在超过 `ttlMs`（30s）时触发刷新。

## D4 facet 接线：registry 优先，切换要显式

`facet/index.js` 只在 `REGISTRY_URL`/`MARKET_REGISTRY_URL` 都未设、且设了 `FD_GATEWAY_URL` 时把远程层
接到网关（`remoteSourceId:"gateway"`、30s 刷新）；`/api/mcp-catalog-sources` 增 `gatewayConfigured`
字段。两者都设时 `registry` 仍是老大——不做隐式优先级翻转。

## D5 验收判据

- `node --test facet/gateway-catalog.test.mjs` → 8 pass（投影同形 / enabled 过滤 / stdio local /
  skipped 零请求 / ok+token / 空目录 unavailable / last-good / ttl / 接线）；
- `node --test facet/mcp-catalog-local.test.mjs` → 31 pass（既有不回归）；
- 真网关冒烟：`fd-mcp-gateway serve --port 7391` → `createGatewayCatalogSource({gatewayUrl:"http://127.0.0.1:7391"})`
  → `status:"ok"`，条目 18 键、端点 `http://127.0.0.1:7391/mcp/local-echo`、`deployment:"local"`。

## 非目标

不改 MCP 运行时连接、不把 skills/contracts/bundles 塞进 MCP 目录（见 proposal Non-goals）。
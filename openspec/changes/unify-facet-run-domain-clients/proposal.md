# Proposal — unify-facet-run-domain-clients (paas delta)

谦面到运行域的客户端此前有两份实现（`run-domain-client.js` 与 `run-bridge-client.js`），
`validateSelections` 逐字复制，且 `run-bridge-client.js` 的 `read` 曾是一个指向 `fetchRun`
的别名——`fetchRun` 返回的是「关联快照」而非运行域 console 视图，`overlayRunBlocks`
因此读不到 `view.blocks`，运行块被静默标为缺席；别名前的版本则是 `runClient.read is not
a function` 的 TypeError。跨仓 change `unify-facet-run-domain-clients`（根 openspec 仓）
定能力面，本 delta 在 paas 仓记录实现落点。

## What

- 删 `facet/run-domain-client.js`，成为单一客户端 `facet/run-bridge-client.js`（读+写+流）。
- 纯函数 `validateSelections` 迁到 `facet/run-selections.js`，客户端与路由都从它导入。
- `read` 成为真实方法（`GET /api/fleets/run-readout`，带短 TTL 缓存），去掉别名。
- `/:id/console` 包 try/catch，运行域故障降级为结构化缺席（`overlay_unavailable`）。
- `facet/index.js` 安装 `installProcessGuards()`（与 gateway 同一函数）。
- 测试用生产 factory `createRunBridgeClient` 驱动 `overlayRunBlocks`，不再手写替身。

## Impact

- 删除：`facet/run-domain-client.js`。
- 新增：`facet/run-selections.js`。
- 改：`facet/run-bridge-client.js`、`facet/fleets-routes.js`、`facet/index.js`、
  `test/facet-run-readout.test.mjs`、`test/facet-run-interaction.test.mjs`、`Dockerfile`、`.github/workflows/ci.yml`。
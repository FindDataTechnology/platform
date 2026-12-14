# Proposal

## Why

2026-12-08，第二片 `platform:sha-743d34c` 真机取证时，cell `3fdc7b8e8ac03b68` 的 `debug/toolRegistry` 返回 `connectState: {}`——不只是一个 server 连不上，而是**连已经挂上的 10 个 server 也一条状态都没有**，观测面整体失效。

根因是生产者侧一行过滤：`dsh-profile-template/platform-preset-bridge.js` 的 `#connectState()` 遍历 `ctx.registry` 时要求

```js
if (runtime?.name !== "@deepseek-ai/dsh-mcp-client") continue;
```

而 cordis 注册插件用的是回调函数名（`cordis/lib/index.js:1676` `name: callback.name`），恒不等于 npm 包名，于是每个 runtime 都被 `continue` 掉，内层一次也没执行。`runtime.fibers` 本身是存在的（同文件 `cordis/lib/index.js:1423` 同款遍历），`connectionStatusIn(fiber)` 也是按 `cellsByFiber.get(fiber.ctx.fiber)` 取值（`dsh-mcp-client/lib/index.js:1269-1271`）——数据一直在，只是被读错了入口。

这条观测面是 1.5、以及所有"声明了但没挂上"类排障的唯一直接证据来源。它空着，就只能靠推断，而推断在这一轮里连续把三个不同原因（凭据、超时、allowlist）认成同一个现象。

## What Changes

- 删掉 `#connectState()` 里那行按注册名过滤的 `continue`；`connectionStatusIn(fiber)` 返回 `undefined` 即"不是 mcp-client 连接"，用它做唯一过滤。
- 把遍历逻辑抽成静态纯函数 `PlatformSdkServer.collectConnectState(registry, identify, filter)`，让这条读路径可以脱开活体 cordis app 被单测覆盖（原来整段都在私有方法里，只能靠真机验证）。
- 默认行为不变：查询参数 `filter`、`closeConfirmed` / `cleanupError` 的附加字段、读不出时返回 `{ error }` 的降级分支，全部保持原样。这次只是把**本来就存在的状态**读出来。

## Capabilities

### New Capabilities

- `mcp-roster-observability`: `debug/toolRegistry` 的 `connectState` 必须按 server 名报出每个已挂载 mcp-client 连接的状态，且不得被非 mcp-client 插件污染。

## Impact

- `paas/dsh-profile-template/platform-preset-bridge.js`：`#connectState` 改调静态 `collectConnectState`。
- 测试：新增 `paas/scripts/test-preset-bridge-connectstate.mjs`（4 用例）。
- 不涉及：连接策略、重连退避、启动预算、allowlist、preset 闭世界。不归档、不推 main。
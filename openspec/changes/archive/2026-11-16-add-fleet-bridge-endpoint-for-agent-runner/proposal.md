# add-fleet-bridge-endpoint-for-agent-runner

## Why

`baseline-fleet-bridge-for-member-pods` 修好了 cell 车道（成员私有 patch 的读面豁免，已上产
`sha-b752feb`），但 agent-runner 那条车道**不是补一行能解决的：它没有可用的端点**。

2026-11-14 实测（用户本人 cell / cheap 集群）：

- runner 的 MCP 行只来自成员 `descriptor.mcpServers` 并集（`agent-runner/manager.js:1828`），
  `compose.js:214-220` 仅在非空时写 patch；该 runner 上 49 个 home / 19 份 `mcp.patch.yml`，
  **0** 份含 `fleet` 或 `fleet-architect`。
- 舰队 MCP 只在 cell 内听环回：`127.0.0.1:41335/<name>/mcp`（`initialize` 对两个名字都 200），
  但 platform Service 只暴露 3100 ⇒ 集群内其它 pod 不可达。
- MCP 网关 `mcp.finddatatech.cloud`（`AGENT_SERVING_REGISTRY_URL`，也就是
  `registryClient.mcpUrlFor` 的基址）`GET /api/servers` 只注册 20 台数据面，**没有 fleet 面**；
  POST `/<name>/mcp` 一律 405。⇒ 就算把 `fleet` 写进 descriptor，行也是死的
  （`failOnStartupError: false` ⇒ 静默消失，不报错）。

后果：跑在 agent-runner 上的舰队岗位拿不到 `report_status`/`escalate`，也读不到自己的舰队。
这与「平台每轮注入岗位身份」自相矛盾，且是**无声**的。

## What Changes

给 runner 一条**可达且有身份**的舰队端点，二选一（设计中定）：

1. **把舰队桥暴露到集群内**：为 `fleet`/`fleet-architect` 起 Service（ClusterIP 即可），
   带鉴权（runner 的 service token）与 `X-Fleet-*` identity 注入，再让 runner 的行指向它；
2. **runner 原生客户端**：像 `fleetReporter`（`AGENT_RUNNER_FLEET_URL` → fleet-observer）那样，
   在 runner 内实现报数/读面，不经过 MCP。

两条都必须满足：身份来自服务端写入（不可由模型伪造）、按 cell 归属过滤、失败可见不静默。

## Impact

- 受影响能力：`agent-fleet-report-lane`（归属与报数通道的载体前提）
- 受影响代码：`agent-runner/manager.js` / `compose.js` / `registry.js`，或 fleet-observer 侧
- 风险：新增集群内鉴权面；工具面放大（读面约 4 个只读工具）
- 前置已就绪：cell 车道修复已上产，`fleet-architect` 的读面按 cell owner 过滤（不跨 cell）

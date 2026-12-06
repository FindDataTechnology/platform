# serve-fleet-bridge-run-snapshot (paas delta)

## Why

`facet/run-bridge-client.js` 请求 `GET /api/fleet-bridge/run`，但运行域只注册了 `/api/fleet-bridge/stream`；网关服务门与 cell 服务通道清单也只放行 `stream`。`resolveFleetId` 因此恒得 `no_run_domain_fleet`，谦面的拍板作答与启停都在第一步停住。本条补端点与两处放行（根 openspec `serve-fleet-bridge-run-snapshot` 的 paas 侧 delta）。

## What Changes

- `server/routes/fleet-bridge.js` 新增 `GET /api/fleet-bridge/run`，与 `/stream` 共用 `authorized()` 与 `findFleetByTemplate`；成功 `{ linked: true, fleetId, run: null }`，失败 401/400/404 分类同流。
- `gateway/fleet-service-door.js` 允许清单加 `fleet-bridge/run`。
- `server/auth.js` 服务通道清单加 `GET /api/fleet-bridge/run`（导出 `AUTH_EXEMPT_SERVICE` 供测试断言）。
- 测试：生产 `createRunBridgeClient` 对真 cell 解析出 fleetId；401/400/404 与放行各有断言。

## Non-goals

不在 `/run` 里复刻 console 视图；运行摘要字段无人消费，返回 `null`。

# Tasks

## 1. 端点与放行

- [x] 1.1 `server/routes/fleet-bridge.js` 新增 `GET /api/fleet-bridge/run`，与 `/stream` 共用 `authorized()` 与 `findFleetByTemplate`；成功 `{ linked: true, fleetId, run: null }`，失败 401/400/404 分类同流。
- [x] 1.2 `gateway/fleet-service-door.js` 允许清单加 `fleet-bridge/run`。
- [x] 1.3 `server/auth.js` 服务通道清单加 `GET /api/fleet-bridge/run`。
- [x] 1.4 新增 `test/fleet-bridge-run.test.mjs`：生产 client 解析出真 fleetId；401/400/404、网关正则、auth 清单各有断言。

## 2. 归档

- [ ] 2.1 随根 openspec `serve-fleet-bridge-run-snapshot` 归档时同步 archive 本条（delta 进 `openspec/specs/facet-run-readout/`）。

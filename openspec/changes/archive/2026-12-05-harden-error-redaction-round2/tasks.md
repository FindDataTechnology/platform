# Tasks

## 1. 红敏器补齐

- [x] 1.1 括号 IPv6（含 IPv4-mapped）与裸 IPv6（`::`/hex/≥3 冒号）→ `<host:port>`。
- [x] 1.2 Windows/UNC 与含空格中间段的绝对路径 → `<path>`；lookbehind 放过 `12/04/2026`。
- [x] 1.3 无 scheme 的敏感 query（`access_token` 等）→ `<redacted>`。
- [x] 1.4 测试 round-two 六样本 + 日期/时间负例。

## 2. 码白名单

- [x] 2.1 `publicCode` 白名单（errno + 平台请求语汇）；未知码 5xx→`internal_error`、4xx→`invalid_request`。
- [x] 2.2 新增 `publicErrorFor(err, { status })`：4xx 保留脱敏原因，5xx 通用文案。
- [x] 2.3 测试未知码映射与 safe code 透传。

## 3. 点位收口

- [x] 3.1 `agent-session.js` 850/919 WS error 经 `redactDetail`。
- [x] 3.2 `fleet-architect`、`pack-author`、`blueprint-author`、`persona-evolution-routes`、`fleets:1219` 及其余 500 处理器改 `publicError`/`publicErrorFor`。
- [x] 3.3 全部 `res.status(500).json({ error: err.message })` 与 `status(err.status || 500)` 处理器收口（含 llm/documents/packs/resources/custom-presets/plugin-supply/blueprints）。
- [x] 3.4 gateway（packs/supply-store/zhiyu/broadcast/cell-disk/fleet-room-bridge/index）、extensions、facet-market、agent-roster、gateway-turn、boards 与 lib result payload 的 `error` 字段经 `redactDetail`。
- [x] 3.5 静态门测试：全仓无 500 处理器或 WS 负载直发 `err.message`。

## 4. 验证

- [x] 4.1 `node --test test/error-redaction.test.mjs` 8/8 绿。
- [x] 4.2 `scripts/test-fetch-timeout.mjs` 10/10；`test-fleet-architect` 11/11；`test-llm-route-override` 12/12；`test-cluster-platform` 8/8；`test-monitoring-health-degraded` 7/7；`test-documents-owner` 4/4。
- [x] 4.3 已知基线红：`test-packs-route-surface` 的冻结路由清单缺 `GET /api/packs/subscriptions/mine`（远端已加路由，与本 change 无关）。
- [x] 4.4 `openspec validate harden-error-redaction-round2 --strict` 通过并归档。

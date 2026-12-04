# Proposal: harden-error-message-redaction (paas)

## Why

审计 server/、gateway/、lib/ 里把 `err.message` 直接送进 HTTP 响应或 WS 的位置，发现三类内部细节会原样到客户端：

- **凭据**：`server/bots/adapter.js` 的 `postJson` 把完整请求 URL 写进异常，而微信 OA / 企业微信适配器把 `access_token` 放在 query（`...?access_token=<token>`）。该消息经 `/api/bots/:id/qr`（`manual(err.message)`）和 `/api/bots/:id/send`（`502 {error: err.message}`）原样返回。`lib/fetch-with-timeout.js` 的 `FetchTimeoutError` 同样把 URL 拼进 message，所以超时也会泄漏 token。
- **内部地址**：`gateway/packs.js`、`gateway/market.js`、`zhiyu-im-bridge`、`voice`、`fleets`、`extensions` 等模板把下游 client 的 `err.message`（可能含 loopback/内网 host:port）拼进 `502` 响应体。
- **内部路径**：`agent-session` 的 workspace 启动失败、`gateway/index.js` 的 cell 数据根删除失败、`hosted-workspace`/`misc` 的 `mkdir` 失败，`err.message` 带着绝对路径（`/data/cells/...`、`/Users/...`）回到浏览器。
- **驱动细节**：`monitoring`/`clusters` 的 500 直接回 `err.message`（SQLite 等驱动文本）。

客户端只需要「失败了 + 稳定 code」；定位细节属于运维日志。

## What Changes

1. 新增 `lib/error-redaction.js`：
   - `redactDetail(text)`：遮 URL（含 query）、IPv4/IPv6 host:port、绝对路径。
   - `publicError(err, {message, code, label})`：通用文案 + code 返回，脱敏后的细节写 `console.error`。
2. **根因两处**：
   - `FetchTimeoutError.message` 不再带 URL（URL 留在 `err.url` 供日志）。
   - `postJson` 抛错不再带请求 URL（微信/企业微信的 token 在 query）。
3. 客户端回通用文案 + code，细节脱敏进日志：`bots` 发送、`monitoring`、`clusters`、`agent-session` workspace 切换、`gateway` destroy、`hosted-workspace`/`misc` 建目录。
4. 保留原因、遮内部值：`zhiyu-im-bridge`、`voice`、`fleets`、`extensions`、`gateway/market`、`gateway/packs` 的 `502` 模板经 `redactDetail`。
5. 测试 `test/error-redaction.test.mjs`：helper 三形态、`publicError` 不回原文、timeout 不回 URL、`postJson` 不回 URL/token。

## Impact

- 能力：新增 `error-surface`（客户端错误面契约）。
- 文件：`lib/error-redaction.js`（新）、`lib/fetch-with-timeout.js`、`server/bots/adapter.js`、`server/routes/{bots,monitoring,clusters,hosted-workspace,misc,zhiyu-im-bridge,voice,fleets,extensions}.js`、`server/agent-session.js`、`server/ws.js`、`gateway/{index,market,packs}.js`、`test/error-redaction.test.mjs`（新）。
- 兼容性：错误体新增 `code` 字段（追加，不改既有 `error`）；`FetchTimeoutError.url` 仍存在，只从 message 移除。
- 风险：低。通用文案会让排障必须看日志（原本就应如此）；未覆盖的 `err.message` 点仍在审计表里标记，后续按同一 helper 收敛。

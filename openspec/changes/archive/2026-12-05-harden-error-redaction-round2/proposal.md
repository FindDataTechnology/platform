# Proposal: harden-error-redaction-round2 (paas)

## Why

独立复核 `harden-error-message-redaction` 后发现三处未收口：

1. **红敏器漏网**：`[::ffff:127.0.0.1]:8080`、无括号 `2001:db8::1:8080`、Windows 反斜杠 `C:\Users\x\app\main.log`、含空格路径只截到首空格（`/var/log/my app/error.log` 尾部泄露）、无 scheme 的 `host/path?access_token=SECRET`。同时把日期 `12/04/2026` 误伤成 `12<path>`。
2. **未覆盖点位**：`agent-session.js` 的两条 WS error 仍发原始 `err.message`；`fleet-architect`、`pack-author`、`blueprint-author`、`persona-evolution-routes`、`fleets:1219` 等 500 仍回原始 message。
3. **错误码裸传**：`publicError` 直传 `err.code`，内部码（如 SQLite/驱动码）会到客户端。

## What Changes

1. `redactDetail` 重写匹配：括号 IPv6（含 IPv4-mapped）、裸 IPv6（`::`/hex 字母/≥3 冒号，放过 `12:30:45`）、Windows/UNC 路径、含空格的中间路径段、无 scheme 的敏感 query（`access_token`/`token`/`api_key`/`secret`/`signature` 等）。路径 lookbehind 放过 `12/04/2026`。
2. 新增 `publicErrorFor(err)`：4xx 保留脱敏后的原因与白名单 code，5xx 走 `publicError` 通用文案。
3. code 白名单：系统 errno + 平台既有请求语汇（`busy`/`duplicate`/`invalid`/`not_found`/`only_provider`/`demo_capacity`/`gateway_unreachable` 等），未知码 → `internal_error`（4xx → `invalid_request`）。
4. 收口点位：`agent-session` 850/919；`fleet-architect`、`pack-author`、`blueprint-author`、`persona-evolution-routes`、`fleets` 及全部 `res.status(500)` 处理器、`status(err.status || 500)` 处理器；`llm`/`documents`/`packs`/`resources`/`custom-presets`/`plugin-supply`/`blueprints`；`gateway/packs`、`supply-store`、`zhiyu`、`routes-broadcast`、`cell-disk`、`fleet-room-bridge`、`boards`、`extensions`、`facet-market`、`agent-roster`、`gateway-turn` 与 lib 内部 result payload 的 `error` 字段。
5. 测试：新增 round-two 样本与日期/时间负例、code 白名单/映射、`publicErrorFor` 4xx/5xx 形态，以及全仓静态门「无 500 处理器或 WS 负载直发 `err.message`」。

## Impact

- 能力：`error-surface`（补充红敏形态与响应面判据）。
- 文件：`lib/error-redaction.js`、约 40 个 server/gateway/lib 文件、`test/error-redaction.test.mjs`。
- 兼容性：4xx 消息保留（脱敏后）；响应可能新增/变化 `code`（未知内部码不再透传）。
- 风险：低。白名单外的业务码会退化为 `internal_error`，若 UI 依赖未知码需补白名单。

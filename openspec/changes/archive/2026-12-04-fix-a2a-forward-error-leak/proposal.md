# Proposal

## Why

与已修 `respondCellDown` 同一形态的最后一处泄漏：`gateway/team-directory.js` 的
`forward`（`/api/teams/:cellId/:handle/a2a` 与 `/request` 门）在 `upstream.on("error")`
里把 `err.message` 原样拼进客户端响应体。执行体不可达时 Node 的传输错误形如
`connect ECONNREFUSED 127.0.0.1:3123`，调用方因此学到本片执行体的回环地址与端口——
基础设施细节，不属于对外契约。

## What Changes

1. `forward` 的 502 错误体对客户端只回通用文案
   `{"error":{"code":"internal_error","message":"Cell unavailable"}}`——状态码与
   `error`/`code` 键语义不变，仅去掉 `err.message` 的拼接。
2. 具体错误经 `redactAddress`（从 `gateway/proxy.js` 导出复用）脱敏 `host:port` 后
   只写服务端日志。
3. 新增 `scripts/test-team-directory-a2a-leak.mjs`：构造执行体端口拒绝连接，红证响应体
   含 `127.0.0.1:<port>`、日志为空；修复后绿证响应体不含地址、日志含错误类型但地址已脱敏。

## Impact

- 能力：`agent-team-serving`（网关转发失败面）。
- 文件：`gateway/proxy.js`（导出 `redactAddress`）、`gateway/team-directory.js`、
  `scripts/test-team-directory-a2a-leak.mjs`（新增）。
- 风险：低。客户端错误文案变短（无细节），状态码 502 与错误键不变；仅日志内容增加。

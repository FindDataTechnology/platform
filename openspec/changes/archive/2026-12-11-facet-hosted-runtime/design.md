# Design

## Context

See proposal.md — Why。现状：谦面（`facet/index.js`）已有 Express 服务、resolveUser、调用键鉴权、fleet/routes 等；**没有**会话端点。执行能力在 C1 内核会话运行层。

## Goals / Non-Goals

- **Goal**：托管端点起/跑/停会话，执行同源内核。
- **Goal**：BYOK 透传不落库；无透传回退用户平台通道。
- **Non-Goal**：不做多租户隔离和跨会话记忆（复用既有 resolveUser 语义即可）；不做计费新面（走既有词元计量读面）。

## Decisions

### D1：执行同源，端点只做"会话生命周期 + 鉴权 + 流式转发"

`session-routes.js` 调 C1 `createSession`，turn 的流式 delta 经 SSE 推给客户端。不复制 adapter 逻辑。

### D2：BYOK 只活在进程内存，会话结束即丢

provider 从请求读出后放进会话对象的私有字段，`DELETE`/超时即清；不写库、不写日志明文。

### D3：平台通道是"已登录用户的默认回退"

无透传 provider 时，用该用户已登录的凭证（`resolveUser` + 已存的 connect token）经词元调用；与 BYOK 互斥，显式决定。

## Risks / Trade-offs

- [托管成为事实标准、本地路径被冷落] → 验收强制"离线本地仍可用"；文档显式声明本地优先。
- [BYOK key 在内存被误打日志] → 结构化日志脱敏；key 不进出日志。
- [SSE 长连接与并发] → 复用既有运行域并发上限；超限结构化拒绝。

## Migration Plan

1. 加 `session-routes.js`（create/turn/stop + SSE）。
2. 挂到 `facet/index.js`，鉴权复用 resolveUser。
3. 回滚：路由是附加，卸载即回到无会话端点现状。

## Open Questions

- 流式用 SSE 还是 WS——先 SSE（浏览器原生、无新依赖），WS 后补若需要双向。

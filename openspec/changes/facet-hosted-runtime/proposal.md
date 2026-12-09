# Proposal

## Why

C1 的内核会话运行层和 C2 的本地 CLI 让「在用户机器上跑一个 pack 的会话」成立。但网页谦面（云端）和不愿本地跑的用户/远端 harness 需要一个**托管会话端点**——这正是 `substrate-kernel` 开闭分界里「托管执行是内核之上的收费服务」的那一层：内核可离线自托管，托管只是可选的便捷叠加，`MUST NOT` 成为内核本地可用性的前置。

本 change 给谦面云加一个托管会话端点：浏览器 / 远端 harness 打它起会话，模型凭证可由客户端**透传用户自己的 provider**，也可显式选平台（词元）便捷通道，但**默认不强制平台账**。

## What Changes

- **新增托管会话端点**：`POST /api/session`（起会话）+ WebSocket/SSE（流式 turn）+ `POST /api/session/:id/turn` + `DELETE`，鉴权沿用既有调用键（`wgk-`）/会话 cookie。
- **执行引擎同源**：端点内部消费 C1 的内核会话运行层（不另造执行），默认 harness = dsh。
- **provider 透传**：请求可带 `provider: {baseUrl, apiKey, model}`；带了就用它（BYOK 透传，不落库、不用于其他用户）；没带才回落到该用户已登录的平台通道（词元）。
- **诚实计费与拒绝**：走平台通道的会话按词元计量；BYOK 透传的会话不计量平台侧 token。
- **本地优先的显式声明**：端点文档与响应明确「这是内核之上的托管便捷层，本地 `facet chat` 是等价的开源路径」。

## Capabilities

### New Capabilities

- `facet-hosted-session`: 谦面云托管会话端点——起/跑/停一个会话，执行引擎同源内核运行层，provider 可客户端透传（BYOK 第一公民），平台通道可选。

### Modified Capabilities

(none)

## Impact

- **代码**：`facet/session-routes.js`（新，Express 路由）、`facet/index.js`（挂载）、流式通道（SSE/WS）。执行走 `packages/facet-kernel` 会话运行层。
- **依赖**：内核会话运行层（C1）；鉴权复用现有 resolveUser / 调用键。
- **数据**：会话记录（内存或短期存储）；BYOK provider **不持久化**（仅存活于该会话的内存）。
- **风险**：托管端点必须不成为开核前置——离线/无托管的本地 `facet chat` 仍完整可用；托管只是浏览器与远端的便捷入口。
- **验收**：网页/远端带用户 BYOK provider 打托管端点跑通一轮；不带 provider 时走该用户平台通道；离线时不依赖该端点。

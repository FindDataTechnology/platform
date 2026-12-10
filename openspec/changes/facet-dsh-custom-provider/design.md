# Design

## Context

e9 实测：本地 anthropic messages stub + `FACET_PROVIDER_BASE_URL/API_KEY/MODEL` 后 dsh 空回合。根因：dsh 内建路由只认自有 provider 名（deepseek-official 等），deepseek-official 强制平台端点；ACP 线无此问题。北极星要求本地/离线可用，dsh 是「只装 node」场景的核心路径。

## Goals / Non-Goals

**Goals**
- dsh 支持任意 OpenAI/Anthropic 兼容端点
- 配置显式 provider 类型消歧
- doctor 自检
- 本地 stub 真跑验收

**Non-Goals**
- 不改 ACP 线（已支持）
- 不做模型协议自动猜测的无限兜底（需显式 provider 类型或默认探测）
- 不动平台自有 provider 的既有行为

## Decisions

**D1：自定义 baseUrl 触发自定义 provider 路由。** `resolveProvider` 检测 baseUrl 非平台域名 → 走通用 openai-compatible / anthropic-compatible provider，不绑定 deepseek-official 名。

**D2：显式 provider 类型消歧。** 支持 `FACET_PROVIDER_TYPE=openai-compatible|anthropic-compatible`（或 facet provider 配置字段），缺省按路径/响应探测（anthropic 路径含 `/v1/messages`，openai 路径含 `/v1/chat/completions`）。

**D3：doctor 读实际路由。** doctor 显示解析后的 provider 类型与端点，不只显示 env 值；不一致则红。

**D4：验收=真 stub 回合。** 用本地标准 stub，不用 mock/单测断言代替。

## Risks / Trade-offs

- [协议探测误判] → 显式 provider 类型优先；自动探测仅兜底
- [平台自有 provider 行为变更] → 仅当 baseUrl 非平台域名时走新路由，平台域名保持原逻辑

## Migration Plan

1. `resolveProvider` 加自定义 baseUrl 分支与类型探测
2. dsh profile 注入自定义 provider 配置
3. doctor 显示实际路由
4. 技能文档 + 验收 stub
5. validate → archive

## Open Questions

无。
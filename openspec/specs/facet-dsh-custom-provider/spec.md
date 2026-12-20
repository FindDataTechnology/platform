# facet-dsh-custom-provider Specification

## Purpose
dsh 内建 harness SHALL 支持用户自定义的 OpenAI/Anthropic 兼容 baseUrl，不经平台端点也能完成一轮真实会话。

## Requirements

### Requirement: dsh 自定义兼容 baseUrl 路由

当 `FACET_PROVIDER_BASE_URL`（或 `facet provider` 写入的等效配置）指向非平台端点时，dsh SHALL 自动注册并路由到 OpenAI-compatible 或 Anthropic-compatible provider，**MUST NOT** 强制使用 `deepseek-official` 或任何平台专属 provider 名。配置中 SHALL 支持显式 `provider=openai-compatible|anthropic-compatible` 以消歧。

#### Scenario: anthropic messages stub + dsh
- **WHEN** 本地 anthropic messages stub 运行在 127.0.0.1，配置 `FACET_PROVIDER_BASE_URL` / `FACET_PROVIDER_API_KEY` / `FACET_PROVIDER_MODEL` 后执行 `facet chat --harness dsh --prompt "ping"`
- **THEN** 请求打到 stub 的 `/v1/messages`，返回非空 assistant 文本，不出现 `turn ended without any assistant output`

#### Scenario: openai-compatible stub + dsh
- **WHEN** 配置 OpenAI-compatible stub 的 baseUrl 并显式 provider=openai-compatible
- **THEN** dsh 请求打到 stub 的 `/v1/chat/completions`，返回非空 assistant 文本

### Requirement: doctor 一致性自检

`facet doctor` SHALL 显示当前 dsh 解析出的 provider 类型与请求端点，当配置的 baseUrl 与实际路由端点不一致时报告为失败并给出修正命令。

#### Scenario: 自定义 baseUrl 被平台 provider 接管
- **WHEN** 用户配置自定义 baseUrl 但 dsh 仍路由到平台端点
- **THEN** doctor 报「配置 baseUrl 与 dsh 实际端点不一致」，提示显式设置 provider=openai-compatible/anthropic-compatible

### Requirement: 技能与文档

facet-chat / facet-harness SHALL 讲清 dsh 自定义 provider 的配置方法、支持协议、以及本地 stub 真跑验收命令。

#### Scenario: 用户照技能文档离线跑一轮
- **WHEN** 用户按技能文档起本地 stub 并配置 facet provider
- **THEN** `facet chat --harness dsh` 真跑非空，不触达平台

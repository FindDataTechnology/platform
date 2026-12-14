# Proposal

## Why

e9 真机实测：`facet chat --harness dsh` 不接受任意 OpenAI/Anthropic 兼容 baseUrl —— 本地起标准 anthropic messages stub，配 `FACET_PROVIDER_BASE_URL/API_KEY/MODEL` 后，dsh 仍出空回合（`turn ended without any assistant output`）。根因：dsh 内建路由只认 `deepseek-official` 等自有 provider 名，而 `deepseek-official` 又强制打自家端点。后果：只装 node 的机器上「facet provider 配自己的 key → 离线跑通」在 dsh 线不成立（ACP 线成立），与北极星「tide/facet 在用户本地好用」直接冲突。

## What Changes

- dsh provider 解析扩展：当 `FACET_PROVIDER_BASE_URL` 指向自定义 OpenAI/Anthropic 兼容端点时，自动注册/注入自定义 provider route（而非强制 `deepseek-official`）
- `facet provider` 配置显式支持 `provider=openai-compatible|anthropic-compatible` 类型，透传 baseUrl/apiKey/model
- `facet doctor` 检查 dsh provider 解析结果：显示的 provider 类型与实际请求端点一致
- 验收：本地起标准 anthropic messages stub（或 openai-compatible stub），`facet provider` 配置后 `facet chat --harness dsh --prompt "..."` 真跑一轮得到非空回复

## Capabilities

### New Capabilities
- `facet-dsh-custom-provider`: dsh 内建 harness 支持任意 OpenAI/Anthropic 兼容 baseUrl——配置、路由解析、doctor 自检、真跑验收。

### Modified Capabilities

（无——ACP 线已支持，只补 dsh 线）

## Impact

- `facet/cli/facet.js`：`resolveProvider` 对自定义 baseUrl 的 dsh 路由注入
- `dsh-profile.js` / `llm-providers.js`：自定义 provider 注册（如由这些模块管理）
- `facet doctor`：dsh provider 一致性检查
- 技能：facet-chat / facet-harness 补 dsh 自定义 provider 配置说明与验收命令

## 验收判据（真机）
1. 本地起标准 anthropic messages stub（含 `/v1/messages`），`FACET_PROVIDER_BASE_URL=http://127.0.0.1:<port> FACET_PROVIDER_API_KEY=test FACET_PROVIDER_MODEL=stub-model facet chat --harness dsh --prompt "ping"` 得到非空 assistant 回复
2. `facet doctor` 显示 provider 类型为自定义兼容、端点为 stub 地址
3. OpenAI-compatible stub 同样真跑通过
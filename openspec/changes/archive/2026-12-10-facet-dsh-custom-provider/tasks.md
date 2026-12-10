# Tasks

## 1. dsh 自定义 provider 路由

- [x] 1.1 `facet/cli/facet.js` `resolveProvider`：检测 `FACET_PROVIDER_BASE_URL` 非平台域名时，构造 openai-compatible/anthropic-compatible provider 配置（baseUrl/apiKey/model），MUST NOT 绑定 `deepseek-official`
- [x] 1.2 显式 `FACET_PROVIDER_TYPE=openai-compatible|anthropic-compatible` 支持；缺省按 baseUrl 路径/响应探测
- [x] 1.3 dsh profile 注入自定义 provider 路由（dsh-profile.js / llm-providers.js 按实际模块）。

## 2. doctor 自检

- [x] 2.1 `facet doctor` 显示 dsh 解析后的 provider 类型与实际请求端点；配置 baseUrl 与路由端点不一致时红 + 给修正命令

## 3. 验收（真 stub 回合）

- [x] 3.1（2026-12-10 真跑：本机 SSE stub /v1/messages + FACET_PROVIDER_TYPE=anthropic-compatible → `facet chat --harness dsh` 返回 `{"ok":true,"text":"STUB_ANTHROPIC_OK"}`，625ms）本地起标准 anthropic messages stub（`/v1/messages`），配置 FACET_PROVIDER_* 后 `facet chat --harness dsh --prompt "ping"` 得到非空 assistant 回复
- [x] 3.2（同日真跑：/v1/chat/completions SSE stub + type=openai-compatible → `STUB_OPENAI_OK`，690ms）本地起 OpenAI-compatible stub（`/v1/chat/completions`），显式 provider=openai-compatible，同样真跑通过
- [x] 3.3（同日实测：两种 stub 下 doctor 各显示 `自定义 anthropic-compatible · route facet-anthropic-compatible · 端点 :18994` / `自定义 openai-compatible · route facet-openai-compatible · 端点 :18995/v1`，一致且端点正确）doctor 在两种 stub 配置下显示一致
- [x] 3.4 `openspec validate facet-dsh-custom-provider --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- 技能改动并入 skills-alignment change tasks（facet-chat / facet-harness 补 dsh 自定义 provider 配置与验收命令）
- 验收 stub 脚本随实现落地
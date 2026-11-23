# Spec Delta

## MODIFIED Requirements

### Requirement: Volces provider is registered as a dsh llm adapter plugin

服务 SHALL 把萬星词元（sub2api）的 OpenAI 兼容端点注册为 dsh `ctx.llm` adapter
（或 llm profile 条目），provider id SHALL 为 `ciyuan`。adapter SHALL 携带 base URL、
API key（取自 `LLM_API_KEY`）、`openai-completions` API 风格与模型名单。该 provider
SHALL 出现在模型选择器的暴露集合中。

**未配置时 MUST NOT 回退到任何第三方地址。** `LLM_BASE_URL` 缺失时，该路 SHALL 处于
「未配置」态（不生成 providers，聊天不可用，静态与 REST 面照常服务），MUST NOT 使用任何
内建的第三方默认端点。理由：一个缺失的 env 不得把客户请求连同平台密钥发往第三方。

旧 provider id `volces` SHALL 作为只读别名被接受（存量 cell 的 settings 与
`llm-default.json` 不需人工改写即可继续工作）；写入路径 MUST 只产生 `ciyuan`。

#### Scenario: Volces adapter loaded at startup
- **WHEN** 服务启动且 `LLM_API_KEY` 与 `LLM_BASE_URL` 均已配置
- **THEN** dsh 运行时加载该 llm adapter，其模型出现在 `list_models` 中

#### Scenario: Volces not configured
- **WHEN** `LLM_BASE_URL` 未配置
- **THEN** 该路不生成 providers，服务照常启动并提供静态与 REST 面
- **AND** 不向任何内建第三方地址发出请求（MUST NOT 有 `|| "<某第三方 URL>"` 形态的兜底）

#### Scenario: 旧 id 仍可读（迁移窗口）
- **WHEN** 存量 cell 的配置里写着 `provider: volces`
- **THEN** 读取方将其解析为 `ciyuan`，会话与模型选择不受影响
- **AND** 之后任何写入都只写 `ciyuan`

#### Scenario: 保留路由判据不依赖字面量
- **WHEN** 前端或后端判断某 provider 是否为 env 驱动的保留路由
- **THEN** 判据 SHALL 是其「保留」语义（如 `reserved` 布尔），MUST NOT 比较 provider id
  字面量——这样 id 变更不再需要跨前后端同步改字面量

### Requirement: Provider credentials are resolved per-request from a hot-reloaded store
The server SHALL route upstream provider API keys (`LLM_API_KEY`) into dsh's `dsh-credentials-local` hot-reloaded credential store (`.credentials.yaml`, 0600 perms) rather than reading them once from `process.env` at boot. A rotated key SHALL reach the **next LLM request** without a dsh process restart, because `dsh-credentials-local` resolves the key per request and hot-reloads the file. The store SHALL be seeded from `process.env` on first run when the file is absent.

#### Scenario: rotated key takes effect without restart
- **WHEN** an upstream provider API key is changed (written to `.credentials.yaml`)
- **THEN** the next LLM request SHALL use the new key
- **AND** the dsh process SHALL NOT be restarted

#### Scenario: credential store seeded from env on first run
- **WHEN** the server starts and `.credentials.yaml` is absent
- **THEN** the server SHALL seed it from the configured `process.env` keys

## ADDED Requirements

### Requirement: 文档与代码对配置契约的描述必须与实况一致

面向开发者的说明文件（`CLAUDE.md`、`README.md`、`DEPLOY.md` 等）在描述环境变量与默认值时
SHALL 与代码里实际读取的名字一致。MUST NOT 描述不存在的变量，MUST NOT 声称存在内建的
兜底密钥（除非确实存在且被明确标注为开发用）。

理由：`CLAUDE.md` 曾声称 `VOLCES_API_KEY` / `VOLCES_BASE_URL` 存在、且 `server.js` 内烘焙了
fallback key；实测这些变量在代码里零命中、也没有烘焙 key。照着它工作的人会建立错误的
系统认知，而没有任何机制会发现这个偏差。

#### Scenario: 文档里的变量名可被代码验证
- **WHEN** 检查文档中声明的每个环境变量名
- **THEN** 每个名字都能在代码的读取点找到对应（或该条目被标注为「历史/已移除」）

#### Scenario: 不声称不存在的兜底凭据
- **WHEN** 文档提到内建兜底密钥
- **THEN** 该密钥要么确实存在，要么该表述被删除

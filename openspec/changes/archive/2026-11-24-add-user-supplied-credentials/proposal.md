# Proposal

## Why

客户要能用自己的模型服务与凭据：自己的 base URL、自己的 API key，并按「tool 继承 server、
server 继承用户」的级联生效。今天这套做不到，且不是差一点，是形状不对。

实测（2026-11-23）：

- **LLM provider 不是 per-user 的**。`llm-providers.js` 的存储是 **一份全局 JSON**
  （`storeDir("llm-providers.json")`），写它的路由是 `requireAdmin`
  （`server/routes/llm.js:91`）。名字叫 "user-managed providers"，但一个用户在
  Models 页面加 provider，全平台共用同一把 key。
- **MCP 侧没有 URL 覆盖位**。`user_mcp_bindings` 只有 `(email, name, enabled)` 三列；
  `resolveCredentials()` 只往 `headers` 里写（`credential-refs.js:434`），从不碰 `url`。
- **两条凭据链各写各的**。LLM 在 `llm-providers.js`，MCP 在 `credential-refs.js`，
  两套存储两套解析，长期必然漂移。
- **paas 侧零 SSRF 防护**。`llm-providers.js` 的 `validateInput` 只做 `URL_RE.test`；
  全仓 grep 不到任何私网/元数据地址拦截。现在没出事只是因为写它需要 admin。
- **每接一个第三方 MCP 都要改三个文件**：`credential-refs.js` 注册一行、加一张 DB 表、
  加一段 UI。词元能通是因为它只有一个固定上游。

## What Changes

- **统一凭据解析器**：一个 `resolveCredential({ scope, server, tool, user })`，
  三层级联（tool → server → user），LLM 与 MCP 两条车道共用。
- **三张 per-user 存储表**：用户默认 / server 覆盖 / tool 覆盖，一律加密存储。
  （现有 `user_registry_credentials` 存明文 token，新表不重复这个错误。）
- **SSRF 闸**（paas 侧，JS）：scheme、私网、云元数据、**mesh 网段 `100.64.0.0/10`**、
  DNS 解析后二次校验、重定向策略。
- **L1 第三方 LLM per-user**：用户在 Models 页面添加自己的 key；URL 从平台内置清单选，
  **不开放自由填写**（自由填写需走 L3 的同一道闸）。
- **L2 MCP key 数据驱动化**：把 `credential-refs.js` 的 20 个手工条目收敛成一份注册表，
  新增第三方从「改三个文件」变成「加一行配置」。
- **L3 MCP URL 覆盖**：**仅对 server manifest 声明 `endpointOverridable: true` 的 server
  开放**；覆盖值过 SSRF 闸。
- **L4 tool 级覆盖**：平台层表达级联；生效面取决于该 server 是否声明
  `credentialScopes: [..., "tool"]`。UI 必须如实标注「不支持按工具配置」。
- **一致性闸适配**：`endpointOverridable` 的 server 从「registry 探针 == 用户实际所连」
  的判据里排除，避免新增假绿。

## Capabilities

### New Capabilities

- `user-credential-resolution`：三层级联的解析契约（谁覆盖谁、缺省如何、失效如何）。
- `credential-url-safety`：用户可影响的目标地址的安全判据（SSRF 边界）。
- `user-llm-providers`：用户自有的模型服务（key + 内置上游清单）。
- `user-mcp-endpoints`：用户可覆盖的 MCP 端点（受 server 能力声明约束）。

### Modified Capabilities

- `dsh-llm-providers`：provider 解析从「全局一份」改为「按 owner 解析」。
- `mcp-integration`：MCP 条目的 url 与 env 解析增加 owner 维度。
- `credential-file-format`：`.credentials.yaml` 的写入从单份改为按 owner 分份。

## Impact

- 代码：新解析器模块、三张表 + 迁移、`llm-providers.js` 存储层重写、
  `dsh-profile.js` 的 per-owner 写入、`credential-refs.js` 注册表化、
  `routes/llm.js` 的鉴权从 `requireAdmin` 拆成「自己的数据」、新 SSRF 模块。
- 前端：Models 页面的 provider 列表按用户、MCP 扩展页加端点覆盖入口、
  能力标注（支持/不支持 per-tool）。
- 安全：新增攻击面（用户提供 URL），必须同时落 `credential-url-safety`。
- 兼容：现有全局 provider 作为「平台默认」继续存在；用户级在其上覆盖。
- 一致性闸：`endpointOverridable` server 的判据要改，否则新功能会让既有闸变假绿。

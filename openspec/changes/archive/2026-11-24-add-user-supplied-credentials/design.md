# Design

## Context

四个能力（L1-L4）共用一条解析链，但今天 paas 里这条链是断成两截的：

```
  LLM 车道                          MCP 车道
  llm-providers.js                  credential-refs.js
  全局 JSON + requireAdmin          per-user ref 表（词元/connector/chatwoot…）
  Admin 加一个 provider，          每个第三方手工注册一行
  所有人共用                          只注入 headers，不碰 url
```

客户要的是「每个客户自己的 base url 和 key，且 per-tool 继承 per-MCP、per-MCP 继承用户」。

## Goals / Non-Goals

**Goals**：三层级联可表达、可生效、可审计；用户提供的 URL 不成为 SSRF 跳板；
新增第三方近乎零成本。

**Non-Goals**：不做自由填 URL 的通用形态（受 server 能力声明约束）；
不改词元的准入/服务面判定；不做跨部署共享。

## Decisions

### D1：一条解析器，两条车道

```
  resolveCredential({ owner, scope, server, tool })
      layer 3  tool   覆盖
      layer 2  server 覆盖
      layer 1  user   默认
      缺省继承上一层；都没有则「无凭据」
                │
                ▼
        { url?, headers?, env? }
                │
        ┌───────┴────────┐
        ▼                ▼
   LLM 车道          MCP 车道
   .credentials.yaml  mcp.patch.yml
   + settings.yaml    的 headers / env
```

解析器只回答「该用什么」，不关心写到哪。这样 LLM 与 MCP 不会各写一套（它们现在就是
各写一套，长期必漂）。

### D2：三张表，一律加密

```sql
user_credentials            (email, scope, field, value_encrypted)
server_credential_overrides (email, server_name, field, value_encrypted)
tool_credential_overrides   (email, server_name, tool_name, field, value_encrypted)
```

`scope` = `llm:default` | `mcp:default`；`field` = `url` | `api_key` | `header:<NAME>`。

**为什么三张不一张**：tool 级行数 = server 数 × 工具数 × 用户数，混进一张表会让索引与
清理都退化。

**为什么加密**：现有 `user_registry_credentials` 存明文 token（`db.js:2690`）。新表不
重复这个错误；旧表另开 change 补（不在本 change 范围，但要写进 risk）。

### D3：用户不能自由填 URL——由 server 能力声明决定

```
  server manifest:
    endpointOverridable: true   → 允许用户覆盖 url（过 SSRF 闸）
    （缺省）false               → 只显示平台地址，不可改
```

理由（这是本设计的核心取舍）：自由填 URL 会让 registry 的探针/自报/一致性闸全部失效——
registry 探的是平台地址，用户连的是另一个地址，两者本来就不同，不是漂移。若不设开关，
今天刚建立的「在册一致」判据会立刻变成假绿。

### D4：L4 生效取决于上游 server，UI 必须如实

平台能表达三层级联，但 MCP 协议是「一个连接一套 header」。per-tool 覆盖只有在
server 自己能接受多凭据时才有意义（如从 env 读多个 key）。因此：

```
  server manifest:
    credentialScopes: ["user","server","tool"]
    toolCredentialEnv: { "<toolName>": "<ENV_NAME>" }
```

UI 对没有 `tool` 能力的 server 显示「该服务不支持按工具配置」。**猜不准的 UI 比没有
UI 更糟**——用户配了以为生效、实际没生效，正是本仓反复出现的缺陷形态。

### D5：SSRF 闸是 L1/L3 的共同前置

```
  checkUrl(url)
    scheme ∈ {https}（dev 可显式放行 http）
    拒绝字面私网/元数据：
      10/8 · 172.16/12 · 192.168/16 · 127/8 · 169.254/16
      100.64/10  ← 我们的 mesh，canonical PG 在 100.64.0.3
      ::1 · fc00::/7 · fe80::/10
      169.254.169.254 · 100.100.100.200（阿里云元数据）
    DNS 解析后二次校验（防 rebind）
    重定向：不跟随，或跟随后再校验
```

`100.64.0.0/10` 是必须的：通用 SSRF 库不会拦，而它是我们自己的内网。

### D6：一致性闸适配

给 registry 条目加 `endpointOverridable` 标记：

```
  false（多数）→ 沿用今天的判据，一字不改
  true（少数）→ 判据改为「平台默认地址可达」+「至少一个用户覆盖端点可达」；
                registry 的工具面只代表平台默认，UI/文档要写明
```

## Risks / Trade-offs

| 风险 | 处置 |
|---|---|
| 用户提供 URL → SSRF | D5 闸先于 L1/L3 落地；L1 首版只开放内置上游（无 URL 输入） |
| 一致性闸变假绿 | D6 同步改，且 `endpointOverridable` 默认全 false |
| 旧凭据表明文 | 本 change 不动它，但列为已知债务；新表一律加密 |
| 注册表化破坏现有 20 个 ref | 迁移必须逐个回归（词元/connector/chatwoot/paper-trading…） |
| per-tool 配了不生效 | D4 的 manifest 声明 + UI 如实标注 |

## Migration

- 全局 provider 保留为「平台默认」层，用户级在其上覆盖 → 无需迁移存量 provider。
- 现有 20 个 credential ref 迁进注册表时保持行为逐条不变，用测试钉住。
- 三张新表走 db migration（本仓是递增 version 的 statements 数组）。

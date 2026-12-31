# ability-endpoint-registry Specification

## Purpose

多机执行面（Windows / 云端 ACP work 节点、容器……）启动的会话也能按逻辑名调用跑在别的机器上的平台 ability（永忆 `fd-memory`、知库 `library` …）：部署层用一份本机的能力端点注册表（`ability-endpoints/1`）把逻辑名映射成真实端点（URL + 认证头），会话装配按注册表把逻辑名解析为 `session/new` 的 MCP 行。

## ADDED Requirements

### Requirement: 能力端点注册表按来源优先级解析且从不猜端点

系统 MUST 按 env `FACET_ABILITY_ENDPOINTS`（内联 JSON）→ env `FACET_ABILITY_ENDPOINTS_FILE` → `<FACET_ROOT | ~/.facet>/ability-endpoints.json` 的顺序读取 `ability-endpoints/1` 注册表；条目 url MUST 是 http/https，headers 可为对象或 `[{name,value}]`，鉴权可用 `headers` / `token` / `tokenEnv` / `headerEnv`；JSON 损坏、schema 不对 MUST 返回 `ok:false` 且 `endpoints` 为空（不猜端点）；单个条目坏 MUST 只进 `invalid`，其余条目照常可用。

#### Scenario: 来源优先级与坏注册表

- **WHEN** 同时设置内联 env 与文件，或只有损坏的 JSON 文件，或文件不存在
- **THEN** 内联 env 胜出且 `source:"env"`；损坏 JSON → `ok:false, error:"invalid-json", endpoints:{}`；文件不存在 → `ok:true, source:"none", endpoints:{}`

### Requirement: 平台义务 MCP 行优先使用注册表端点且审计面不泄密

`platformMcpObligationRows` MUST 在注册表含 `fd-memory` / `library` 条目时以注册表端点产出对应 http 行并计入 `wired`；没有注册表条目时 MUST 回落旧的本机义务装配（本机 token 端点 / 本机 stdio 脚本），输出逐字节不变；返回值的 `endpointRegistry` 审计摘要 MUST 只含 `ok` / `source` / 可公开的 `path` / names / invalid，不得含任何端点 header 或令牌。

#### Scenario: 注册表命中且摘要无密

- **WHEN** 注册表给出两个带 `Authorization` 头的端点
- **THEN** http 行 2 条、`wired=["fd-memory","library"]`，整个返回值 JSON 序列化后不含令牌字面量

### Requirement: 无 pack 的 work 会话也挂平台义务 MCP 行

`openWorkHarnessSession` 对没有 pack 上下文的 harness 卡（plain / capability-set）MUST 把平台义务行合入同一个 `session/new` 的 MCP 计划（`FACET_WORK_PLATFORM_OBLIGATIONS=0` 可关；CDP 桥不承载 MCP → `none`）；有 pack 的会话 MUST 保持原路径（义务行已在 pack 计划里，不得重复）。

#### Scenario: plain 卡 + doubao-acp 的 session/new 带两个义务行

- **WHEN** plain 卡、`FACET_ABILITY_ENDPOINTS` 给两个 http 端点、harness 为 `doubao-acp`
- **THEN** `session/new` 的 `mcpServers` 有两行 stdio 桥行，args 含 `--url` 该端点与 `--header "Authorization: Bearer …"`；`platformMcp.rows` 记这两个名字

### Requirement: harness 车道名与传输映射统一

`mcpRowsForHarness` MUST 将工作节点车道名 `doubao-acp` / `claude-acp` / `codex-acp` 归一为 `doubao` / `claude` / `codex`，`doubao-cdp` 与未知 harness 保持 `unknown` → `unavailable`；`doubao`（stdio）MUST 把 http 行经 `http-mcp-stdio-bridge.mjs`（绝对 node 路径 + 绝对脚本路径）桥成 stdio 行，`claude` / `codex` MUST 原样发 http 行。

#### Scenario: doubao-acp 走桥、claude-acp 原样

- **WHEN** 同一个 http 行分别以 `doubao-acp` 与 `claude-acp` 请求 wire 行
- **THEN** `doubao-acp` → `mode:"stdio"` 且行带 `type:"stdio"` / `command` / `args`；`claude-acp` → `mode:"http"` 且行与输入深等

### Requirement: Windows 上 doubao stdio MCP 行携带基础系统环境变量

在 win32 上，发给 doubao（stdio transport）的 MCP 行（桥行与原生 stdio 行）env MUST 携带白名单基础变量（`SystemRoot`、`windir`、`SystemDrive`、`ComSpec`、`PATH`、`TEMP`、`TMP`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、`HOMEDRIVE`、`HOMEPATH` 中存在的项）；行自身声明的 env MUST 优先、同名不重复；非 Windows MUST 保持 `env: []`；该白名单 MUST NOT 含任何令牌/密钥类变量名。

#### Scenario: win32 行带基础 env，darwin 仍为空

- **WHEN** 同一注册表分别以 `platform:"win32"` 与 `platform:"darwin"` 生成 doubao-acp 的 stdio 行
- **THEN** win32 行 env 含 `SystemRoot` 与 `PATH`；darwin 行 env 为 `[]`；把含令牌的环境传入不会出现在行 env

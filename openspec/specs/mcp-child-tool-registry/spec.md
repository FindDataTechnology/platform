# mcp-child-tool-registry Specification

## Purpose
定义 child 的 MCP 工具面与 patch 声明之间的一致性契约：声明条目必须出现在 child 的 tool registry；缺失必须可观测、可自愈；分层启动（tiering）只在存在热插投递通道时启用。

## Requirements

### Requirement: 声明条目必须出现在 child tool registry

系统 SHALL 以 child 自身的 tool registry 作为“工具面已交付”的唯一判据。`mcp.patch.yml` 声明的每个 server 名 MUST 在 registry 的 `byServer` 中出现；安装/组合/预检层的绿灯 MUST NOT 被当作已交付。

#### Scenario: patch 声明 27 条而 registry 只有 11 条

- **WHEN** `mcp.patch.yml` 有 27 条 insert（含 `fd-commitment-registry`），`--dump-config` 也回显 27 条，而 child registry 的 `byServer` 只有 core 的 11 个
- **THEN** 该次安装的 `mcpRoster` 为 `verified:false`、`missing` 列出 16 个缺失 server 名（含 `fd-commitment-registry`），调用方不得把它读成 installed

#### Scenario: 全量在册

- **WHEN** 声明的每个 server 都在 registry 的 `byServer` 中
- **THEN** `mcpRoster` 为 `verified:true`、`repaired:false`，不触发任何重启

#### Scenario: 预检通过但工具不在册

- **WHEN** `mcp-preflight` 对某 server 报 `state:ok / initialize 200`，但 registry 的 `byServer` 没有它
- **THEN** 判据以 registry 为准，该 server 记入 `missing`；预检结果 MUST NOT 被用来宣称工具面可用

### Requirement: 缺失必须可观测

系统 SHALL 把 child 的插件装载/apply/mount 失败行转发到平台日志，并保留 server 名。仅匹配 `mcp-client(` 前缀的过滤 MUST NOT 作为唯一转发条件。

#### Scenario: cordis 装载失败不带 mcp-client 前缀

- **WHEN** child stderr 出现不含 `mcp-client(` 的插件装载失败行（如 `failed to load ...`、`plugin ... failed`）
- **THEN** 该行以 `[dsh-bridge] child: ...` 出现在平台日志中，且原样保留 server 名与错误文本

#### Scenario: 20 个条目消失且零日志

- **WHEN** patch 声明 27 条、registry 只发布 11 条且平台日志没有任何相关 child 行
- **THEN** 视为可观测性缺陷：验收判红，要求先补转发再看根因

### Requirement: 缺失必须可自愈且不得静默

系统 SHALL 在一次空闲重建内自愈缺失的声明条目，并在有界时间内重读 registry；重建后仍缺失时 MUST 如实返回 `verified:false` 与 `missing` 名单。child 忙时 MUST 推迟重建而不是打断回合。

#### Scenario: 一次重建后全量在册

- **WHEN** 首次读回 11/27 缺失，child 空闲，执行一次重建后 registry 含全部 27 个
- **THEN** `repaired:true`、`verified:true`，且重建次数恰好为 1

#### Scenario: 重建后仍缺失

- **WHEN** 重建后 registry 仍只有 core 的 11 个
- **THEN** 返回 `verified:false`、`repaired:true`、`missing` 仍列 16 个，日志点名“child never registered them (mcp-client mount failure)”

#### Scenario: 回合进行中

- **WHEN** 读回缺失时 child 正在流式回答
- **THEN** 不重建，返回 `deferred:true`、`verified:false`，把重建留到回合边界

### Requirement: tiering 只在有热插投递通道时启用

系统 SHALL 在无 MCP 热插（`PLATFORM_MCP_HOTSWAP=0`）的部署中关闭分层启动，一次写全量 patch 并在 boot 加载；deferred 层 MUST NOT 在没有投递通道时被写出并宣称“已交付”。

#### Scenario: hot-swap 关闭的部署

- **WHEN** `PLATFORM_MCP_HOTSWAP=0`
- **THEN** `mcpTieringEnabled()` 返回 false，boot 写全量 patch（27 条），不存在 `deferred N server(s) written ...` 的“写完等重启”路径

#### Scenario: hot-swap 开启的部署

- **WHEN** `PLATFORM_MCP_HOTSWAP` 未设置或为 `1`
- **THEN** 允许分层启动，deferred 层由 HMR 热插投递，且显式 `MCP_STARTUP_TIERING=0` 仍可关闭

#### Scenario: 无投递通道却仍分层

- **WHEN** hot-swap 关闭而 tiering 仍开启，deferred 层写完只靠 child 重启“代偿”
- **THEN** child 重建后仍只挂 core 集，注册表停在 11 个 server——该形态判为缺陷

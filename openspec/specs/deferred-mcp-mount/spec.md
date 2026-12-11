# deferred-mcp-mount Specification

## Purpose
core 档就绪后的 deferred MCP server 补挂交付通道：首写核心集换取快就绪，就绪后把其余 server 通过既有 deferred 轮补挂进运行中的子代理，并以重读 registry 的 roster 计数作为唯一对账证据。本能力把该通道从 cell 路径延伸到 runner/compose 路径，且可由 runtime-profile 轴独立启用。

## Requirements

### Requirement: 就绪后 deferred server 走既有 deferred 轮补挂

core 档 SHALL 在就绪前只挂载核心 MCP 子集；就绪后 SHALL 通过既有 `deferredTier` 写面把其余 deferred server 全量写入补丁、按既有生命周期重启或热替换子代理，并在重启/替换之后重读 registry。deferred 写面 MUST NOT 占用就绪预算；其预算判定复用 `applyMcpStartupBudget` 的 deferred 分支。

补挂完成后的 roster 对账 SHALL 以重读 registry 的结果为准：进入子代理工具 registry 的 server 数 SHALL 等于核心集 + 已成功补挂的 deferred 集；任一 deferred server 未进 registry SHALL 在日志/证据中点名，MUST NOT 视为已挂载。

#### Scenario: 就绪后 deferred server 进入 roster

- **WHEN** 一个 `mcpStartup: core` 的部署有超过核心集的 MCP server，且子代理已就绪
- **THEN** 就绪后出现一次 `deferredTier` 全量写与（需要时的）重启/热替换，重读 registry 后非核心 server 出现在 roster，日志记录 deferred 交付数量

#### Scenario: deferred 写面不吃就绪预算

- **WHEN** deferred 轮写入一个超时较慢的非核心 remote server
- **THEN** 该 server 的启动耗时不计入首写就绪分段；就绪分段只覆盖核心集挂载

### Requirement: runner/compose 路径具备就绪后交付阶段

runner/compose 物化 SHALL 只决定首写补丁集；子代理就绪后的二次 deferred 改写 SHALL 由运行时生命周期驱动，而不是在 spawn 前一次性写死。该路径补齐后，core 档被过滤的非核心 server 在子代理生命周期内可被补挂；`all` 档 SHALL 保持现状一次性全量写、与既有产物逐字节等价。

#### Scenario: runner 路径 core 档补挂非核心 server

- **WHEN** 一个 core 档子代理经 runner/compose 物化并在 runner 上就绪
- **THEN** 就绪后存在与 cell 路径同语义的 deferred 交付阶段，非核心 server 经重读 registry 进入 roster

#### Scenario: all 档不触发 deferred 阶段

- **WHEN** 一个 `mcpStartup: all` 的部署在 runner 路径物化
- **THEN** 首写即全量集，不产生就绪后二次改写，物化产物与本能力引入前逐字节一致

### Requirement: runtime-profile 轴独立启用 deferred 交付

`runtime-profile` 的 `mcpStartup: core` 声明 SHALL 能独立启用 deferred 交付通道，MUST NOT 把旧的 `MCP_STARTUP_TIERING` 环境变量总闸作为前置条件；未提供热替换能力的 harness 上，SHALL 降级为既有一次性全量写行为，且在物化 warning 中点名该 harness 不具备后挂载通道，MUST NOT 静默承诺补挂。

#### Scenario: 不依赖旧 tiering 总闸

- **WHEN** `MCP_STARTUP_TIERING` 未设置或为默认值，而档位声明 `mcpStartup: core`
- **THEN** deferred 交付阶段仍按档位语义生效

#### Scenario: 无热替换 harness 显式降级

- **WHEN** 目标 harness 不声明后挂载/热替换旋钮，却被部署到一个 core 档
- **THEN** 物化时给出点名 warning，该 harness 上不承诺就绪后补挂，行为回落到一次性全量写

# harness-runtime-assembly Specification

## Purpose
Capability 统一声明与运行时沙箱装配（runtime-assembly/1），以及可恢复 ACP 会话与同会话重试（创建自 facet-capability-sandbox-runtime）。

## Requirements


### Requirement: 统一 capability 与 binding

系统 SHALL 将 skills、MCP、API、RBAC、知识库、工具统一为 capability kind，能力声明与 atom MAY 携带 `binding` 元数据对象（最多 16 键）。非对象或超限 binding MUST 报 `capability_binding_invalid`。`runtime-assembly/1` MUST 把 api/rbac 分别挂载到 `mounted.apis`/`mounted.rbac` 并保留 binding，同时挂载 skills/mcp/knowledge/tools。

#### Scenario: capability 类型与 binding 校验

- **WHEN** 校验含 api/rbac 与 binding 的 manifest，或校验含非对象 binding 的声明
- **THEN** 合法声明校验通过且 atom 保留 binding；非法 binding 报 `capability_binding_invalid`；装配后的 mounted 按类型完整呈现

### Requirement: 持久层与沙箱临时装配

系统 SHALL 提供 `runtime-assembly/1`：以 `capability-set/1` 与记忆层为持久输入，显式输出 `persistentLayers.capability` 与 `persistentLayers.memory`（均持久），并把智能体运行时标记为 `runtime.mode=ephemeral-sandbox`，声明写入边界（workspaceWrites=task-cwd-only、hostWrites=forbidden、persistentState=[capability, memory]）与可恢复会话配置。同一输入 MUST 生成相同 `assemblyId`/`digest`；篡改装配、错过 goal、缺快照、权限不足或非法 binding MUST fail-closed。

#### Scenario: 确定性装配与 fail-closed

- **WHEN** 用相同 capability-set/记忆包构建两次装配，或篡改 goal/digest，或使用缺权限/跨 goal/缺快照输入
- **THEN** 两次 assemblyId/digest 相同；persistentLayers 标记 persistent 且 runtime.mode=ephemeral-sandbox；verify 捕获篡改；缺权限报 RUNTIME_PERMISSION_DENIED、跨 goal 报 RUNTIME_GOAL_MISMATCH、缺快照报 CAPABILITY_SET_REQUIRED

### Requirement: 运行时装配持久化与 HTTP/CLI/看板可见面

系统 SHALL 将运行装配存入共享 PG `harness_runtime_assemblies`，提供 `GET/POST /api/harness/runtime/assemblies`、`GET /api/harness/runtime/assemblies/:id`、overview.runtimeAssemblies 以及 `facet spec runtime assemble|list|show`，并在 observability.html#harness-layer 展示运行装配。未认证 MUST 401、跨租户 MUST 403、篡改快照 MUST 400、不存在 MUST 404，缺 PG 时 MUST 显式失败不得伪装成功。

#### Scenario: 持久化与真实读写面

- **WHEN** 通过 HTTP/CLI 保存、读取、列出运行装配，并读取 overview 与看板
- **THEN** 记录按 assemblyId 可读回且租户隔离；overview 含 runtimeAssemblies；看板展示 assemblyId、goal、能力层、记忆层、挂载计数、可恢复会话与时间

### Requirement: 可恢复 ACP 会话与同会话重试

系统 SHALL 为同一 goal 生成稳定 sessionKey（`goal:<goalId>`）与稳定 worker sessionId（`facet-goal-<sessionKey>-<harness>`）。ACP adapter 恢复会话 MUST 优先 `session/load`，失败或不支持再尝试 `session/resume`，二者都失败才回落 `session/new` 且如实标记 resumed（flotilla lane MUST 抛 `SessionResumeRequiredError`）。`createSessionHarnessExecutor` MUST 仅对可重试失败（429/quota/rate limit/timeout/transport/ACP exit 等）按指数退避最多重试 7 次，每次重试重新打开同一 sessionId 续接 agent-side 原始上下文，并在 facts/evidence 中记录 attempts、recoveredAttempts、resumed 与 attemptHistory（失败条目 retryable=true，恢复成功条目 recovered=true）；不可重试错误（auth/401/403/MCP startup failed/-32601/-32602）MUST 立即失败不重试。

#### Scenario: 跨进程恢复与稳定会话

- **WHEN** 同一 goal 的两个 work task 跨进程执行（或本机 doubao ACP 双进程探针）
- **THEN** 首轮 session/new，次轮经 session/load 且 resumed=resume，能回答首轮记住的词；work card 含稳定 sessionKey/harnessRetry/runtimeAssembly

#### Scenario: quota 重试同会话与不可重试即停

- **WHEN** 首 attempt 返回 429 quota exceeded (710022004)，或返回 MCP startup failed/auth 错误
- **THEN** quota 失败按退避重试并经 session/load 续接同一会话，facts/evidence attempts=2、recoveredAttempts=true、attemptHistory 两条；不可重试失败 attempts=1、无延迟重试且不换会话

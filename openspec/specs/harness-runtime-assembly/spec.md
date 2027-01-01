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

### Requirement: ACP 聊天会话按需驻留（park / unpark）

交互式 `#/chat` 的 `AcpChatSession` MUST 在回合结束且无在飞回合时自动 park：终止 ACP 子进程组释放常驻进程，持久化 `acpSessionId`、`lifecycle` 与 `sessionCheckpoint`（schema `acp-session-checkpoint/1`）；逻辑会话不得随进程退出丢失。下一轮或服务重启后 MUST 按 `session/load` → `session/resume` → `session/new` 的顺序恢复，前两者成功时重新下发 model/effort 并标 `resumeState.state=resumed`（带 method/fromParkedAt），都失败回落新会话并标 `new_fallback`（保留 previousAcpSessionId/error）。`session/load` 回放的历史 `session/update` MUST 在握手期间丢弃，不得混入当前回合或提前触发 idle-flush。`GET /api/acp-chat/stats` MUST 暴露 `{liveSessions,residentProcesses,parkedSessions,activeTurns,persistedSessions,autoParkAfterTurn}`，会话摘要 MUST 带 resident/parked/lifecycle/sessionCheckpoint/resumeState；`FACET_ACP_CHAT_AUTO_PARK=0` 可显式关闭默认自动 park。

#### Scenario: 回合结束释放进程、按需恢复与重启续接

- **WHEN** 交互会话完成一轮（或服务从磁盘重载会话记录后再发一轮）
- **THEN** 回合结束后 ACP 子进程已退出且 `resident=false`/`parked=true`、checkpoint 落盘；下一轮经 `session/load`（或 `session/resume`）恢复并回答首轮记住的词，回放旧文本不泄漏为本轮输出；agent 不支持恢复时回退 `session/new` 并标 `resumeState.state=new_fallback`，旧 acpSessionId 保留在 previousAcpSessionId

#### Scenario: 多逻辑会话零常驻进程

- **WHEN** 两个逻辑会话各完成一轮后查询 `GET /api/acp-chat/stats`
- **THEN** `persistedSessions=2`、`parkedSessions=2`、`residentProcesses=0`；其中一个会话下一轮能恢复上下文

### Requirement: 能力账本绑定与复用闭环

能力声明与 capability atom MAY 携带可选 `ledgerId`；`capability-set/1` 快照 MUST 保留该字段（旧快照无 ledgerId 时摘要保持兼容）。`runtime-assembly/1` MUST 把选中 atom 绑定到能力账本能力：绑定能力状态不是 `ready` 时 MUST 报 `RUNTIME_CAPABILITY_NOT_READY`，显式提供 `ledgerId` 但账本缺失或严格模式（`requireLedgerReady=true`）未绑定时 MUST 报 `RUNTIME_CAPABILITY_NOT_BOUND`。装配持久化成功后 MUST 幂等记录对应能力复用事件（`evidenceRef=runtime-assembly:<assemblyId>`），账本漂移（保存时能力不存在/非 ready）MUST fail-closed。

#### Scenario: ledgerId 进入快照并强制 ready

- **WHEN** 带 `ledgerId` 的能力声明经 manifest→atom→capability-set 进入运行时装配，账本能力为 ready 或 draft，或严格模式无绑定时保存
- **THEN** ledgerId 保留且 ready 能力绑定成功、`persistentLayers.capability.ledger.bound=1` 并幂等写入复用事件；draft 报 RUNTIME_CAPABILITY_NOT_READY；严格模式未绑定报 RUNTIME_CAPABILITY_NOT_BOUND；无 ledgerId 旧快照仍可装配

### Requirement: 沙箱边界实际强制

`runtime-assembly/1` 的写入与环境边界 MUST 在宿主真实执行而非只声明：在 macOS/Linux/Windows 上 `workspaceWrites=task-cwd-only`/`hostWrites=forbidden` MUST 通过 `@anthropic-ai/sandbox-runtime`（srt 0.0.84）只允许写任务 cwd、系统临时目录与 agent 状态目录，越界写 MUST 被拒绝；`secrets=by-reference` MUST 过滤环境中的凭证类变量（`*_TOKEN/*_SECRET/*_API_KEY/*_PASSWORD/*_CREDENTIAL/*_AUTH` 等）并保留枚举的 `secretRefs`/`envAllowlist` 与显式 agent/credential env；cwd 逃逸 `workspaceRoot` MUST 报 `SANDBOX_CWD_ESCAPE`；网络默认由 srt proxy allowlist 强制（`srt-proxy-allowlist`），macOS doubao 因 AhaNet 绕过 HTTP_PROXY 使用 srt 文件系统隔离 + 不受限网络并 MUST 如实标 `srt-filesystem-only-unrestricted-network`，不得伪报为 proxy allowlist。真实 doubao ACP 在沙箱与过滤环境下 MUST 能完成 `initialize` 与 `end_turn`。

#### Scenario: 越界写拒绝、凭证过滤与真实 ACP 沙箱运行

- **WHEN** 在 macOS 上以 task-cwd-only 边界运行沙箱测试，或通过 `openAcpSession` 以真实 doubao ACP 执行一回合
- **THEN** 任务 cwd 内写入成功、HOME 非状态目录写入被拒绝且文件不存在；凭证类环境变量被过滤、显式绑定保留；真实 ACP 探针输出 `workspaceWrites=os-sandbox` 且 `end_turn` 返回「沙箱」

### Requirement: 运行执行审计、检查点、会话租约与回合幂等

系统 SHALL 在共享 PG 维护 `harness_runtime_executions`、`harness_runtime_checkpoints`、`harness_runtime_leases`、`harness_runtime_turns` 四表。每次 work-session 回合 MUST 自动记录运行执行审计（assembly/session/attempt/resumed/resumeDegraded/recovered/错误）与回合账本；成功回合 MUST 写入/更新持久检查点并在下次打开同一 sessionKey 时把检查点摘要注入 systemPrompt。同一 `tenant+project+sessionKey+harness` 并发打开时 MUST 通过租约保证只一个 base lane 写者，竞争者 MUST 派生确定性 `#lane-<8hex>` fork sessionKey，stop MUST 释放租约。相同 task+prompt 且已完成（fingerprint 相同）的回合 MUST 幂等重放持久结果并标 `idempotent-replay`，不得重复执行副作用；抛出异常/失败回合 MUST NOT 记为 completed。ACP 原生恢复不可用回落 `session/new` 时 MUST 标 `resumeDegraded=true` 与 `resumeError`，并在 facts/evidence 与审计中保留。HTTP/CLI/overview/看板 MUST 暴露 executions/checkpoints/leases/turns 读面且 fail-closed。

#### Scenario: 自动审计、检查点、幂等重放与 fork lane

- **WHEN** 真实 PG 下执行同一 goal sessionKey 的 work-session 回合、二次同 task+prompt 重试、以及 base 会话持有租约时打开第二会话
- **THEN** executions/turns 各写一行、成功回合写 checkpoint 并在下次提示词中携带摘要；二次执行返回 idempotent-replay 且不再调用 ACP turn；第二会话得到 `#lane-<8hex>` fork 且 lease.contendedBy 指向 base holder；stop 后租约清空；HTTP 与 CLI 读面返回一致记录且 overview/看板展示计数与表格

#### Scenario: 原生恢复降级与检查点兜底

- **WHEN** agent 不支持或 session/load 恢复失败，普通 lane 回落 session/new；或此前 attempt 抛出失败后同一回合重试
- **THEN** turn 结果、facts/evidence 与运行执行审计携带 resumeDegraded=true/resumeError；失败回合不会被写成 completed 也不会被下一次重试误判为已完成；重启后的 systemPrompt 包含上次成功检查点摘要与输出摘要

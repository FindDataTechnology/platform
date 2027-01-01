# Capability 与运行时装配（runtime-assembly/1）

> 蓝图：`product-blueprints/long-term-collaboration.yaml` v14（`us-collab-capability-runtime`、`us-collab-acp-session-continuity`）
> OpenSpec：`openspec/changes/archive/2026-12-26-facet-capability-sandbox-runtime/`（归档后合并进 `openspec/specs/harness-runtime-assembly/spec.md`）
> 相关：`docs/spec-driven-harness.md`（Harness 契约、能力账本）、`docs/multi-harness-memory.md`（跨 harness 记忆契约）

## 1. 核心模型：持久层 × 临时沙箱

把技能、MCP、API、RBAC、知识库、工具统一看作 **capability**，把长期积累的结论/标准/叙事看作 **memory**。两者是持久层；智能体的一次运行只是按 `capability-set/1` 与记忆包组装出来的 **临时沙箱**（`runtime.mode=ephemeral-sandbox`）。沙箱进程可以销毁重建，但能力与记忆不随之消失。

`runtime-assembly/1` 明确区分：

- `persistentLayers.capability`：来源 `capability-set/1`、确定性 digest、选中数量与按 kind 统计。
- `persistentLayers.memory`：harness 无关地址（`hmem:<tenant>:<project>:<scope>`）、包版本、记忆/叙事 ID 与引用。
- `runtime.mode = ephemeral-sandbox`：写入边界 `workspaceWrites=task-cwd-only`、`hostWrites=forbidden`、`secrets=by-reference`、`network=declared-capabilities-only`、`persistentState=[capability, memory]`、`teardown=session-stop-clears-process`。
- `runtime.mounted`：`skills/mcp/apis/rbac/knowledge/tools` 六类挂载结果，api/rbac 保留 `binding`。
- `runtime.session`：`key=goal:<goalId>`、`resumable=true/false`、重试与恢复策略。

统一 capability 种类：`skill | mcp | knowledge | tool | api | rbac`（账本额外允许 `memory`）。能力声明与 atom 可携带可选 `binding`（对象、最多 16 键），非法时返回 `capability_binding_invalid`。

装配是 **确定性** 的：`assemblyId = asm:<sha256 前 16 hex>`，`digest = sha256:<稳定序列化>`。校验（`verifyRuntimeAssembly`）会重新计算 digest、比对 goal 并拒绝篡改；权限不足报 `RUNTIME_PERMISSION_DENIED`、目标不一致报 `RUNTIME_GOAL_MISMATCH`、缺快照报 `CAPABILITY_SET_REQUIRED`。

## 2. 持久化与可见面

| 层 | 位置 | 说明 |
| --- | --- | --- |
| 纯模块 | `lib/capability-runtime.js` | `buildRuntimeAssembly` / `verifyRuntimeAssembly` / `runtimeAssemblySummary` / `renderRuntimeAssemblyMarkdown` / `normalizeMemoryLayer` |
| 存储 | 共享 PG `facet` 库 `harness_runtime_assemblies` | `lib/harness-layer-store.js`：`saveRuntimeAssembly` / `getRuntimeAssembly` / `listRuntimeAssemblies`，按 tenant/project 隔离，无 SQLite 回退 |
| HTTP | `facet/harness-routes.js` | `POST/GET /api/harness/runtime/assemblies`、`GET /api/harness/runtime/assemblies/:id`，`/api/harness/overview` 带 `runtimeAssemblies`；401/403/400/404 fail-closed |
| CLI | `facet/cli/spec-commands.mjs` | `facet spec runtime assemble --file <card-or-json>`、`list`、`show <assemblyId>` |
| 看板 | `facet/web/public/observability.html#harness-layer` | “运行装配”卡片与表格：assemblyId、goal、能力层、记忆层、挂载计数、可恢复会话、时间 |

## 3. 可恢复 ACP 会话（带原始上下文续接）

目标：一个 Goal 反复迭代 7 次，中途 ACP 因额度/进程退出而停止，重启后应带着该 Goal 的原始 agent-side 会话历史继续，而不是空白 `session/new`。

- **稳定会话身份**：Goal work card 写入 `input.sessionKey = goal:<goalId>`；`facet/cli/work-session.mjs` 生成稳定 `sessionId = facet-goal-<sanitized sessionKey>-<harness>`，跨轮次/跨进程一致。
- **恢复顺序**（`agent-runner/harness/acp.js`）：优先 `session/load`（标准 ACP 跨进程恢复），失败或 agent 不支持再尝试 `session/resume`，二者都失败才回落 `session/new` 并如实标 `resumed: "new"`。flotilla lane 两者都失败仍抛 `SessionResumeRequiredError`，不静默换新会话。
- **重试策略**（`packages/facet-kernel/src/work.js` `createSessionHarnessExecutor`）：
  - 可重试：`429`、`quota`、`rate limit`、`710022004`、timeout、transport/ACP exit 等；
  - 不可重试：`401/403/auth`、`MCP startup failed`、`-32601/-32602`；
  - Goal 默认 `harnessRetry = { maxAttempts: 7, baseDelayMs: 1000, maxDelayMs: 30000 }`，指数退避；
  - 每次 attempt 独立 openSession/turn/stop，但都重开同一个稳定 `sessionId`，从而由 agent 原生会话历史续接；facts/evidence 记录 `attempts`、`recoveredAttempts`、`attemptHistory`（失败条目 `retryable: true`，成功恢复条目 `recovered: true`）与 `resumed`。
- **运行时装配注入**：`work-session.mjs` 在 systemPrompt 追加 `runtime-assembly/1` 摘要（持久能力层、记忆层、沙箱边界、可恢复会话 key），并返回 `runtimeAssembly` 摘要；Goal work card 直接携带完整 `input.runtimeAssembly`。

### 真实探针

```bash
node scripts/probe-acp-session-load.mjs
```

本机 `~/.local/share/doubao-native/node_modules/.bin/doubao`（2.41.1 原生 ACP）实测结果：

```json
{
  "first":  { "resumed": "new",    "text": "已记住" },
  "second": { "resumed": "resume", "text": "蓝鲸7742" },
  "ok": true
}
```

两个独立 ACP 进程、同一 sessionId，第二个进程经 `session/load` 恢复并答出首进程让记住的词。

### 3.1 交互会话按需驻留：`#/chat` 的 park / unpark

`facet/acp-chat.js` 的 `AcpChatSession` 不再让每个逻辑会话永久占用一个 ACP 子进程：

- **回合结束自动 park**：`runTurn()` 结束且无在飞回合时，向 ACP 进程组发 SIGTERM（超时 SIGKILL），释放进程与连接；记录 `lifecycle={state:"parked",reason,parkedAt,pid}` 与 `sessionCheckpoint`（schema `acp-session-checkpoint/1`，含 `acpSessionId/cwd/harness/model/effort/turnIndex/lastTurnId/lastStatus/title`）。
- **按需恢复**：下一轮或服务重启后，若记录中有 `acpSessionId`，优先 `session/load`，不支持或失败再试 `session/resume`，成功写 `resumeState={state:"resumed",method,fromParkedAt}` 并重新下发 model/effort；两者都失败回落 `session/new` 并写 `resumeState={state:"new_fallback",error,previousAcpSessionId}`。`session/load` 回放的历史 `session/update` 在握手期间被丢弃，不混入当前回合。
- **可见面**：`GET /api/acp-chat/stats` 返回 `{liveSessions,residentProcesses,parkedSessions,activeTurns,persistedSessions,autoParkAfterTurn}`；`GET /api/acp-chat/sessions` 与 `/sessions/:id` 摘要带 `resident/parked/lifecycle/sessionCheckpoint/resumeState`。`FACET_ACP_CHAT_AUTO_PARK=0` 可关闭路由默认自动 park（`registerAcpChatRoutes({autoParkAfterTurn})` 可显式覆盖）。
- **真实探针**：`node scripts/probe-acp-chat-park.mjs`（doubao ACP 2.41.1）验证首轮后进程退出（park ~42ms，RSS ~77MB 释放）、第二轮 `session/load` 召回「蓝鲸7742」、从磁盘重载会话模拟服务重启后仍经 `session/load` 召回。

## 4. 测试与验证面

```bash
node --test test/capability-runtime.test.mjs
TIDE_ALLOW_PG_IN_TESTS=1 TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 \
  TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=facet \
  FACET_NARRATIVE_DATABASE_URL='postgresql://chengsishi@127.0.0.1:5432/facet' \
  node --test test/harness-runtime-pg.test.mjs
node --test test/acp-session-continuity.test.mjs
node scripts/probe-acp-session-load.mjs
```

已知边界：`scripts/acp-cdp-bridge.mjs` 声明 `loadSession:false`，CDP 无原生会话恢复，本轮只在运行时装配中如实声明会话能力，不伪造 CDP 续接；跨 harness 长期记忆仍走 `harness-memory-contract/1`。

## 5. 第二轮收口：真实强制、账本绑定与可恢复执行闭环（2026-12-26）

第一轮把“能力/记忆持久层 + 临时沙箱装配 + 可恢复 ACP 会话”做成骨架；第二轮把 5 个缺口补成真实执行约束（对应 change `facet-runtime-enforcement-closure`、蓝图 v15 第十九条故事 `us-collab-runtime-enforcement-closure`）。

### 5.1 能力账本绑定与复用闭环

- 能力声明与 capability atom 新增可选 `ledgerId`（`CAPABILITY_DECL_KEYS` 约束），`capabilityAtomsFromManifest` / `normalizeCatalogAtoms` / `selected` 保留；`capabilitySetDigest` 仅在存在 `ledgerId` 时纳入，旧快照摘要保持兼容。
- `lib/capability-runtime.js` `buildRuntimeAssembly` 新增 `ledgerCapabilities` / `requireLedgerReady` / `checkpoint`：按 `selected.ledgerId` → 账本 `id` 与 atom id 精确匹配 → `ledger.metadata.packAtomId` 绑定；被绑定能力必须 `ready`（否则 `RUNTIME_CAPABILITY_NOT_READY`）；带 `ledgerId` 但账本缺失或 `requireLedgerReady=true` 时未绑定报 `RUNTIME_CAPABILITY_NOT_BOUND`；无 `ledgerId` 且非严格模式进入 `unbound`，不破坏旧快照。
- `persistentLayers.capability.ledger` 记录 `{schema:"runtime-ledger-binding/1", checked, required, total, bound, unbound, bindings[]}`；`persistentLayers.runtime.checkpoint` 记录 `{schema:"runtime-checkpoint-ref/1", ...}`，verify/summary/Markdown 均展示。
- `lib/harness-layer-store.js` `saveRuntimeAssembly`：当 `ledger.checked && bindings.length>0` 时自动（幂等）调用 `recordCapabilityReuse`，`evidenceRef=runtime-assembly:<assemblyId>`、`outcome=reused`、`actor=runtime-assembly`；保存前检测账本漂移，能力不存在/非 ready 抛 `RUNTIME_LEDGER_DRIFT`。
- HTTP `POST /api/harness/runtime/assemble` 与 `facet spec runtime assemble` 自动读取 store 能力账本（可用 `useLedger:false` / `--no-ledger` 关闭），并支持 `requireLedgerReady` 与 `checkpoint` 字段。

### 5.2 沙箱边界实际强制（`lib/runtime-sandbox.js`，schema `sandbox-enforcement/1`）

- **写入边界**：`workspaceWrites=task-cwd-only` / `hostWrites=forbidden` 通过开源 `@anthropic-ai/sandbox-runtime`（srt，固定 0.0.84）真实执行：每个 ACP 会话生成独立 srt settings/profile，仅放行任务 cwd（原路径 + realpath）、系统临时目录与 agent 运行状态目录（`.cache`、`.claude`、`.codex`、`.config`、`.local/share/doubao-native`、`.local/state`、`.npm`、`Library/Application Support/{doubao_cli,doubao-cli,agent_infra,DoubaoWork}`、`Library/Caches/{doubao_cli,doubao-cli,agent_infra,Doubao}`、`Library/Logs/{doubao_cli,Doubao}`、`Library/Keychains`、`Library/.iphonems`、`~/Doubao`、`~/DoubaoWork`，仅存在的目录加入）。macOS 底层由 srt 生成 Seatbelt profile，Linux 由 bubblewrap，Windows 由 srt-win（需交互式会话执行一次 `npx @anthropic-ai/sandbox-runtime windows-install`，Linux 需 bubblewrap/socat/ripgrep）。
- **环境边界**：`secrets=by-reference` 时过滤凭证样式环境变量（名称匹配 `API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|ACCESS_KEY|AUTH`），保留安全白名单（PATH/HOME/TMPDIR/LANG/LC_*/XDG_*/代理/证书等）以及枚举的 `secretRefs` / `envAllowlist` 和显式 `agent.env` / `credential.env` 绑定。注意：**不是全量白名单**，非凭证类环境变量仍会透传，文档与实现保持一致；要做严格白名单需显式列 `envAllowlist`。
- **cwd 边界**：`assertSandboxCwd` 要求绝对路径；逃逸 `workspaceRoot` 抛 `SANDBOX_CWD_ESCAPE`。
- **网络边界**：默认由 srt 本地 proxy 按 allowedDomains 强制（`srt-proxy-allowlist`，来自 `boundary.networkAllowlist` 与模型/凭证 baseUrl，空 allowlist 拒绝全部出站）。**已知例外**：macOS 上 doubao CLI 2.41.1 的 AhaNet 原生网络栈忽略 HTTP(S)_PROXY 并直接发 TLS socket，srt allowlist 无法承载它的控制面预检；因此 macOS doubao 会话经 `lib/srt-fs-only-launcher.mjs` 仍使用 srt 文件系统/读写沙箱，但移除网络代理白名单（`osSandbox.directNetwork=true`，`enforcement.network=srt-filesystem-only-unrestricted-network`），不得宣称对其网络做了 OS 级拦截。
- `facet/cli/facet.js` `openAcpSession` 新增 `sandbox` 参数：编译 policy → 过滤 env → `buildSandboxSpawnSpec` 包装 command/args/env 注入 `spawnSpec`；无 sandbox 参数时行为保持不变；返回 `sandboxEnforcement` 摘要。
- 真实探针 `node scripts/probe-acp-sandbox.mjs`：本机 doubao ACP 2.41.1 在 `darwin:srt`（`srt-filesystem-only-unrestricted-network`）+ allowlist env 下 `initialize` 成功并 `end_turn` 输出「沙箱」，记录 `workspaceWrites=os-sandbox`、`hostWrites=os-sandbox`、`secrets=env-allowlist`、`enforcement.network=srt-filesystem-only-unrestricted-network`。沙箱测试：`test/runtime-closure-pg.test.mjs` 实测 cwd 写入成功、HOME 非状态目录写入被拒（非零退出、文件不存在）、cwd 逃逸报 `SANDBOX_CWD_ESCAPE`。

### 5.3 每回合审计、检查点、租约与幂等（共享 PG `facet`）

新增 4 表与 CRUD（`lib/harness-layer-store.js`）：

| 表 | 作用 | 关键字段 |
| --- | --- | --- |
| `harness_runtime_executions` | 每次 attempt 的 turn 运行审计 | `execution_id`（`rte:<hash(tenant,project,assemblyId,sessionKey,taskId,attempt)>`）、assembly/session/harness/attempt/status、resumed、resume_degraded、recovered、error、metadata |
| `harness_runtime_checkpoints` | 每个 sessionKey 的持久检查点 | `checkpoint_key`、session_key/session_id/harness/assembly_id、status、attempts、last_turn_key、summary、state（含 `lastPromptSummary`/`lastOutputSummary`） |
| `harness_runtime_leases` | 同会话单写者租约 | `lease_key`、session_key/harness、holder、expires_at；`acquireRuntimeLease` 条件更新仅当过期或同 holder 可获取 |
| `harness_runtime_turns` | 回合幂等账本 | `turn_key`、task_id/assembly_id、fingerprint、status（started/completed/failed）、attempt、result |

`facet/cli/work-session.mjs` 真实接入：

- 打开会话：优先 `opts.runtimeAuditStore`，其次 `opts.harnessLayerStore`（需具备 `saveRuntimeAssembly`+`saveRuntimeExecution`），否则仅在配置了 PG env（`FACET_NARRATIVE_DATABASE_URL`/`TIDE_PG_*`）时创建并 `ensureSchema`；无 PG 时自动跳过（`FACET_RUNTIME_AUDIT=0` 可显式关闭）。
- 租约：按 `baseSessionKey` 申请（TTL 900s，holder=`task:<taskId|baseKey>`）；被占用时派生确定性 `forkKey = baseSessionKey#lane-<8hex>`，`leaseMeta` 记录 `baseKey/effectiveKey/lane/acquired/contendedBy/holder`，`stop()` 时释放自己持有的租约。
- 检查点注入：打开时读取上次 `getRuntimeCheckpoint`，将检查点摘要（含上次 prompt/output 摘要、attempts、resumed/resumeDegraded）追加到 systemPrompt；成功 turn 后写回检查点。
- 回合生命周期 `attachRuntimeLifecycle`：计算 `fingerprint=shortHash({taskId,sessionKey,harness,prompt})`、`turnKey`；已 `completed` 且 fingerprint 相同则直接返回持久结果并标 `idempotentReplay:true, resumed:"idempotent-replay"`，不调用 ACP turn、不重复副作用；`started` 但无完成结果标 `replayedInterrupted`；`failed` 可重新执行；**抛异常/失败绝不写 completed**；成功记录 checkpoint；每次写 execution 审计（`metadata` 含 `turnKey`/`fingerprint`/`idempotentReplay`/`replayedInterrupted`/`sandboxEnforcement`/`ledger` 摘要等）。
- 执行器重试：`createSessionHarnessExecutor` 每次 attempt 带 `attempt` 重开同一 sessionId，成功恢复条目标 `recovered=true`；`resumeDegraded` / `resumeError` 进入 facts/evidence 与运行审计。

### 5.4 ACP 原生恢复降级兜底

`agent-runner/harness/acp.js` `#ensureSession` 在普通 lane（非 flotilla）遇到以下情况时标 `resumeDegraded=true` 与 `resumeError`，turn 结果携带：agent 不声明 `session/load` 且没有可用恢复；`session/load` 与 `session/resume` 都失败后回落 `session/new`（`resumed:"new"`）。flotilla lane 仍抛 `SessionResumeRequiredError`，行为不变。

### 5.5 可见面：HTTP / CLI / 看板

- HTTP（`facet/harness-routes.js`）：`GET/POST /api/harness/runtime/executions`、`GET /api/harness/runtime/executions/:id`、`GET /api/harness/runtime/checkpoints`、`GET /api/harness/runtime/leases`、`GET /api/harness/runtime/turns`；overview 增 `runtimeExecutions:{total,recent}`、`runtimeCheckpoints:{total,recent}`、`runtimeLeases:{total,active,recent}`。
- CLI（`facet/cli/spec-commands.mjs`）：`facet spec runtime executions|execution --id|checkpoints|leases|turns`，支持 `--tenant/--project/--session-key/--task-id/--status/--goal/--limit`。
- 看板（`facet/web/public/observability.html#harness-layer`）：新增「运行执行」「检查点」pill/卡片与表格；运行装配表展示 ledger bound/unbound、checkpoint、sandbox enforcement；执行/检查点表展示 assembly/session/task/attempt/status/resumeDegraded/recovered 等字段。

### 5.6 测试与容量

- 新测试 `test/runtime-closure-pg.test.mjs`（5 项）：env 凭证过滤；macOS srt 越界写拒绝；cwd 逃逸；能力账本绑定 ready/draft/strict 与自动幂等复用；真实 PG 运行时生命周期（审计/检查点/幂等重放/并发 fork lane/租约释放）。
- 扩展：`test/harness-runtime-pg.test.mjs`（HTTP/CLI 运行审计读面，2 项）、`facet/observability-html.test.mjs`（7 项）；`test/acp-session-continuity.test.mjs`（3 项）。
- 手工作为真实探针：`node scripts/probe-acp-sandbox.mjs`、`node scripts/probe-acp-session-load.mjs`。
- 契约：`node scripts/tide-audit-contract.mjs --blueprint long-term-collaboration --ledger --strict` → `ok:true, openGateFailures:0, archivedDebt:0`；能力种子 `node scripts/seed-harness-capabilities.mjs --json` → 20 个能力全部 ready（tenant `default`），新增 4 个复用事件。

## 6. 第三轮收口：能力自主沉淀闭环（`capability-candidate/1`，2026-12-26）

### 6.1 候选核心与复用优先判重

- `lib/capability-precipitation.js`：候选身份 `cand:<sha256(tenant|project|kind|name)[:16]>`；kind/name/evidenceRef 校验 fail-closed；`planCapabilityCandidateProposal` 在 ready 账本上输出 `ledgerMatches` 与 `recommendation`（精确/高相似 ready→`reuse`，同名 draft/deprecated→`merge`，其余→`adopt`）；重复观测幂等合并去重证据，保留 promoted/rejected 决策；`buildPromotedCapability` 直接复用账本 `normalizeCapability` 校验 contract/tests/sourceRefs。
- `extractUnboundCapabilityProposals` 从 runtime assembly 的 `persistentLayers.capability.ledger.unbound` 提取候选；`extractRuntimeResultProposals` 从 turn result 的 `capabilityProposals`/`capabilityCandidates` 提取结构化提议（非法条目进 errors 不中断回合）。

### 6.2 PG 候选队列与显式晋升

- 共享 PG `facet` 新增 `harness_capability_candidates`；store 方法 `proposeCapabilityCandidate`（幂等 upsert + 判重）、`getCapabilityCandidate`、`listCapabilityCandidates`（tenant/project/status/kind/recommendation 过滤）、`promoteCapabilityCandidate`（校验后原子写 ledger ready + 候选 promoted，重复 promote 幂等 `alreadyPromoted`，metadata 保留 candidateId/evidenceRefs）、`rejectCapabilityCandidate`（保留 rejectionReason/操作者，已晋升拒绝报错）、`capabilityCandidateAudit`（`capability-candidate-audit/1`：proposed/promoted/rejected、byKind、byRecommendation、evidenceCoverage/promotionRate）。

### 6.3 运行时成功回合自动沉淀

- `facet/cli/work-session.mjs` `attachRuntimeLifecycle` 在成功回合写入时调用 `collectRuntimeCapabilityCandidates`：把 assembly unbound 提案与 result 结构化提案合并后按 tenant/project 提议，证据加入 `runtime-turn:<turnKey>` 与 `runtime-assembly:<assemblyId>`；摘要写入 `runtimeAudit.capabilityCandidates`、execution metadata 与 checkpoint `state.capabilityCandidateIds`。候选沉淀全程 best-effort，不阻断成功回合；幂等重放/失败回合不重复沉淀。

### 6.4 可见面与测试

- HTTP：`GET/POST /api/harness/capability-candidates`、`GET /:id`、`POST /:id/promote`、`POST /:id/reject`；overview 增 `capabilityCandidates`（total/proposed/promoted/rejected/byRecommendation/recent/audit）；未认证 401、跨租户 403；缺失/被拒/已晋升错误码映射 404/409/400。
- CLI：`facet spec capability candidates [--status --kind --project]`、`candidate --id`、`propose --file/--kind/--name/--contract/--evidence/--source_refs`、`promote --id --file/--capability_id/--contract/--tests/--source_refs`、`reject --id --reason`。
- 看板：`observability.html#harness-layer` 新增能力候选 pill（proposed/total）、卡片（已晋升/复用建议/采纳建议）、表格（候选/种类名称来源/复用推荐与匹配/证据/状态/更新时间）。
- 测试：`node --test test/capability-precipitation.test.mjs test/capability-precipitation-pg.test.mjs facet/observability-html.test.mjs`；真实运行树冒烟与截图见 `capability-precipitation-board.png`。

## 7. 第四轮：运行时记忆自主沉淀与复用回执（`memory-precipitation/1`，2026-12-26）

- 纯规则 `lib/memory-precipitation.js`：提取 `result.memoryProposals`/`memoryCandidates` 并补 `runtime-turn`/`runtime-assembly` 证据；`planMemoryCandidateProposal` 以同租户/同地址的 active 记忆与既有候选/回执做 reuse-first 判重（reuse/merge/supersede/rejected/adopt）；`buildMemoryUsageEvent` 生成确定性 `(entryId, turnKey)` 回执；`buildMemoryPrecipitationAudit` 汇总候选状态/推荐/种类与入口复用率、回执计数。
- PG：`harness_memory_candidates` 增加 recommendation/matches/updated_at；新增 `harness_memory_usage_events` 与 store 方法 `proposeMemoryCandidate`、`recordMemoryUsage`（幂等递增 used_count，跨租户/不存在/非 active 跳过）、`listMemoryUsageEvents`、`memoryPrecipitationAudit`。
- 运行时：work-session 成功回合后自动沉淀 pending 候选并记录注入记忆复用回执，摘要进入 `runtimeAudit`/execution metadata/checkpoint state；失败/幂等重放不重复；失败不阻断成功回合。
- 可见面：HTTP 候选过滤与 `overview.memory.candidates`；CLI `facet spec memory audit|usage`；看板记忆候选 pill/卡片/表格。
- 测试：`node --test test/memory-precipitation.test.mjs test/memory-precipitation-pg.test.mjs facet/observability-html.test.mjs`。

## 8. 第五轮：记忆反馈、维护计划与显式过期（`memory-maintenance/1`，2026-12-26）

- 纯策略 `lib/memory-maintenance.js`：对 active 记忆输出确定性 `expire/review/keep` 计划（矛盾主导/长期未复用过期→`expire`；未验证矛盾/矛盾压力/低置信/陈旧空闲→`review`），`summary/actions/expireEntryIds/reviewEntryIds` 可解释排序；`mmr:<sha1[:20]>` 运维 ID。
- 存储 `lib/harness-layer-store.js`：`harness_memory_entries` 追加 `expired_at/expire_reason`、新增 `harness_memory_maintenance_runs`；`recordMemoryUsage` 首次成功回执同步 `success_count+1` 并刷新 `last_verified_at`；`planMemoryMaintenance/runMemoryMaintenance/listMemoryMaintenanceRuns`，默认 dry-run、显式 apply 仅状态迁移不删除行，过期条目退出 active `memoryContextPack`；跨租户/项目/scope 隔离。
- 可见面：HTTP `GET/POST /api/harness/memory/maintenance` 与 `/runs`、overview `memory.maintenance`；CLI `facet spec memory maintenance [--apply/--stale-days/--max-age-days/--max-contradictions/--min-confidence]` 与 `maintenance-runs`；看板 `observability.html#harness-layer` 记忆维护 pill/卡片/维护动作表。
- 测试：`node --test test/memory-maintenance.test.mjs test/memory-maintenance-pg.test.mjs facet/observability-html.test.mjs`；真实运行烟测覆盖 3 轮 runtime 复用成功计数、矛盾维护 dry-run/apply 与过期退出上下文包。


## 9. 第六轮：记忆评审与固定生命周期（`memory-review/1`，2026-12-26）

- 纯核心 `lib/memory-review.js`：`memory-review/1` 的 `keep/pin/unpin/expire` 决策与 `mrev:<sha1[:20]>` 审计 ID；仅 active 条目可评审，跨租户/缺失/非 active 显式报错；`keep` 只刷新审查字段不虚增复用计数，`pin/unpin` 维护固定保护，`expire` 迁移 `review:manual` 并保留行。
- 存储 `lib/harness-layer-store.js`：`harness_memory_entries` 追加 pinned/reviewed 列，新增 append-only `harness_memory_reviews`；`reviewMemoryEntry` 事务内 `FOR UPDATE` + 幂等 `ON CONFLICT`（`duplicate=true`），`listMemoryReviews` 支持 tenant/project/entry/decision 过滤。
- 维护策略 `lib/memory-maintenance.js` 与上下文包 `lib/harness-memory-contract.js`：pinned 条目免自动过期、矛盾转 `pinned_contradicted` review；`reviewedAt` 计入活动且从未复用过期需同时满足 age/idle 门槛；上下文包 pinned 优先并携带 `pinned` 标记。
- 可见面：HTTP `GET/POST /api/harness/memory/reviews`、overview `memory.reviews`、CLI `facet spec memory review|reviews`、看板 `#harness-layer` 记忆评审/固定 pill、卡片、评审表。
- 测试：`node --test test/memory-review.test.mjs test/memory-review-pg.test.mjs facet/observability-html.test.mjs`；真实运行烟测覆盖 HTTP/CLI keep/pin/unpin/expire、pinned 矛盾计划与看板渲染。

## 10. 第七轮：记忆评审队列与批量治理（`memory-review-queue/1` + `memory-review-batch/1`，2026-12-26）

- 纯核心 `lib/memory-review-queue.js`：维护计划 `review/expire` 动作→只读评审队列（高/普通/低优先级、expire 先于 review、矛盾数/空闲天数/entryId 排序），`recommendationWhy` 给出确定性推荐决策依据，`mrq:` 队列 ID 与 summary 分布；批量输入归一化/fail-closed 规划/顺序不敏感 `mrb:` 批次 ID。
- 存储 `lib/harness-layer-store.js`：`harness_memory_reviews.batch_id`、`harness_memory_review_batches`、`runMemoryReviewBatch`（dry-run 仅审计批次；apply 单事务行锁迁移 + append-only 评审行，幂等重放，跨租户冲突）、`get/listMemoryReviewBatches`。
- 可见面：HTTP `review-queue`、`review-batches`（默认 dry-run/显式 apply）、overview `memory.reviewQueue/reviewBatches`、CLI `memory review-queue|review-batch|review-batches` 与看板队列/批量表。
- 测试：`node --test test/memory-review-queue.test.mjs test/memory-review-queue-pg.test.mjs facet/observability-html.test.mjs`。

## 11. 第八轮：跨 harness 记忆传递（`memory-transfer-bundle/1` + `memory-transfer-plan/1`，2026-12-26）

- 纯核心 `lib/memory-transfer.js`：`memory-transfer-bundle/1` 确定性导出 active 记忆（只含内容/证据/来源，不含本地计数/pin/review 状态），按 `sourceEntryId` 排序、证据必填、digest 寻址 `mtb:`、fail-closed 校验；`memory-transfer-plan/1` 按目标地址冲突给出 insert/supersede/duplicate/conflict/skip，仅显式 `supersede` 覆盖，新条目带 `source.transfer` provenance 且重置本地状态；`mti:` 导入运行 ID 对 bundle/目标/策略/模式/actor/note/时间敏感。
- 存储 `lib/harness-layer-store.js`：`harness_memory_transfer_runs` 审计表；`exportMemoryTransfer`、`runMemoryTransferImport`（dry-run 只落审计；apply 单事务行锁、supersede 旧 active 并插入新条目、幂等重放、跨租户冲突）、`get/listMemoryTransferRuns`。
- 可见面：HTTP `transfer/export|import|runs`、overview `memory.transfer`、CLI `memory transfer-export|transfer-import|transfer-runs` 与看板记忆传递 pill/卡片/运行表。
- 测试：`node --test test/memory-transfer.test.mjs test/memory-transfer-pg.test.mjs facet/observability-html.test.mjs`。

## 12. 第九轮：记忆传递冲突收件箱与显式解决（`memory-conflict/1` + `memory-conflict-resolution/1`，2026-12-26）

- 纯核心 `lib/memory-conflict.js`：冲突快照记录（`mcf:` 确定性 ID、sourceItem/targetSnapshot/targetContentHash/run-bundle provenance、`memory-conflict-summary/1`）与显式解决规划（`keep_target`/`merge_evidence`/`accept_source`、`mcr:` 审计 ID、已解决/stale fail-closed、accept_source 的 transfer+conflictId provenance）。
- 存储 `lib/harness-layer-store.js`：`harness_memory_conflicts` 表；`runMemoryTransferImport` apply 时同事务建冲突行并回填 `item.conflictId`；`get/listMemoryConflicts` 与 `resolveMemoryConflict` 事务内行锁冲突行+地址条目、merge 只并集证据/tags、accept supersede 旧 active 并插入新 active 条目、已解决/target stale 分别 409。
- 可见面：HTTP `/api/harness/memory/conflicts`（列表/详情/解决）、overview `memory.conflicts`、CLI `memory conflicts|conflict|conflict-resolve` 与看板记忆冲突 pill/卡片/冲突表。
- 测试：`node --test test/memory-conflict.test.mjs test/memory-conflict-pg.test.mjs facet/observability-html.test.mjs`。

## 13. 第十轮：记忆血缘与跨 harness 溯源审计（`memory-lineage/1` + `memory-lineage-summary/1`，2026-12-27）

- 纯核心 `lib/memory-lineage.js`：只读血缘图（supersede/transfer/conflict_resolution 节点与边、确定性旧→新链排序、active head、local/transfer external origin、harnesses/crossHarness/hops、resolvedConflicts、stats），八类 fail-closed 异常（断链/循环/多 active/无效 transfer provenance/缺 run/缺 conflict/未解决 conflict/缺冲突结果），`summarizeMemoryLineages` 汇总与 compact 列表投影；不写任何表、不复制外部条目。
- 存储 `lib/harness-layer-store.js`：只读 `getMemoryLineage(entryId,{tenantId})` 与 `listMemoryLineages({tenantId,projectId,scope,limit})`，核对 transfer bundle 存在性，租户/项目/范围隔离，跨租户详情 null。
- 可见面：HTTP `/api/harness/memory/lineage` 与 `/entries/:id/lineage`、overview `memory.lineage`、CLI `memory lineage|lineages` 与看板记忆血缘 pill/卡片/血缘表。
- 测试：`node --test test/memory-lineage.test.mjs test/memory-lineage-pg.test.mjs facet/observability-html.test.mjs`。

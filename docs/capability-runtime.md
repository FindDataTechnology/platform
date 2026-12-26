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

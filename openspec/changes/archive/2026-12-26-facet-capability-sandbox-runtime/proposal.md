---
stories: [us-collab-capability-runtime, us-collab-acp-session-continuity]
---

# Change: facet-capability-sandbox-runtime

## Why
用户明确把 skills、MCP、API、RBAC、知识库、工具等统一视为 capability：能力层与记忆层是持久化层，智能体运行时应当是按需组装 capability 的临时沙箱运行态，这样才能保持灵活性与可持续迭代。同时，自迭代中的 ACP 会话必须能跨进程停止/额度失败带原始上下文续接，否则“重启”等于空白重来，上下文丢失、迭代质量低、成本高。

## What Changes
- 统一 capability 契约：`packages/facet-kernel/src/capability-assembly.js` 的 kinds 扩展 `api`/`rbac`，声明与 atom 支持可选 `binding`（对象、最多 16 键，非法报 `capability_binding_invalid`）；`lib/capability-ledger.js` kinds 扩展 `mcp/api/rbac/knowledge/memory`。
- 新增 `lib/capability-runtime.js`（`runtime-assembly/1`）：以 `capability-set/1` 与记忆层为持久输入，输出确定性装配（`assemblyId=asm:<16hex>`、`digest=sha256:…`）、显式 `persistentLayers.capability/memory` 与 `runtime.mode=ephemeral-sandbox`、挂载能力（skills/mcp/apis/rbac/knowledge/tools）、边界、可恢复会话配置；提供 verify、summary、Markdown 渲染与 fail-closed 校验（缺权限、跨 goal、缺快照）。
- 持久化与可见面：`lib/harness-layer-store.js` 新增 `harness_runtime_assemblies` 表与 CRUD；`facet/harness-routes.js` 新增 `GET/POST /api/harness/runtime/assemblies`、`GET /api/harness/runtime/assemblies/:id` 与 overview.runtimeAssemblies；`facet/cli/spec-commands.mjs` 新增 `facet spec runtime assemble/list/show`；`facet/web/public/observability.html` Harness 面板新增运行装配卡片与表格。
- 执行链续接：`agent-runner/harness/acp.js` 恢复顺序改为 `session/load` 优先、`session/resume` 兼容、最后回落 `session/new`（flotilla lane 仍报 `SessionResumeRequiredError`）；`lib/goal-loop-work-adapter.js` work card 写入稳定 `sessionKey=goal:<goalId>`、`harnessRetry={maxAttempts:7,baseDelayMs:1000,maxDelayMs:30000}` 与 `runtimeAssembly`；`facet/cli/work-session.mjs` 生成稳定 sessionId `facet-goal-<sessionKey>-<harness>` 并注入运行时装配 Markdown；`packages/facet-kernel/src/work.js` 的 `createSessionHarnessExecutor` 增加可重试判定（429/quota/timeout/transport/ACP exit 等）与指数退避重试，每次 attempt 重开同一 sessionId 续接原会话，并记录 `attempts/recoveredAttempts/attemptHistory/resumed`。
- 新增真实探针 `scripts/probe-acp-session-load.mjs`：本机 doubao 原生 ACP 两个独立进程验证 session/load 跨进程恢复上下文。
- 蓝图 v14 新增 `us-collab-capability-runtime` 与 `us-collab-acp-session-continuity`；文档 `docs/capability-runtime.md`。

## Stories
- `us-collab-capability-runtime` — 能力与记忆持久化，运行时沙箱按 capability-set 临时装配
- `us-collab-acp-session-continuity` — 可恢复 ACP 会话：重启或额度失败后带原始上下文续接同一会话

## Impacts
- 代码：`packages/facet-kernel/src/capability-assembly.js`、`lib/capability-ledger.js`、`lib/capability-runtime.js`、`lib/harness-layer-store.js`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`agent-runner/harness/acp.js`、`lib/goal-loop-work-adapter.js`、`facet/cli/work-session.mjs`、`packages/facet-kernel/src/work.js`、`facet/web/public/observability.html`。
- 测试/探针：`test/capability-runtime.test.mjs`、`test/harness-runtime-pg.test.mjs`、`test/acp-session-continuity.test.mjs`、`test/facet-goal-loop-drive-pg.test.mjs`、`scripts/probe-acp-session-load.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v14、`docs/capability-runtime.md`、本 change `harness-contract.yaml`/`acceptance.yaml`/`specs/`。

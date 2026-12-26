---
stories: [us-collab-runtime-enforcement-closure]
---

# Change: facet-runtime-enforcement-closure

## Why
上一轮落地了能力/记忆持久层与临时运行时装配、可恢复 ACP 会话，但仍只是第一版骨架：沙箱边界主要是声明而非执行隔离；能力账本 ready 与运行时装配没有闭环、也没自动记复用；每次真实执行回合没有自动持久化审计；同 goal 并发会话会互相覆盖、重试没有幂等保护；原生 session/load 失败回落新会话时缺少降级标记与持久检查点兜底。

## What Changes
- 能力账本约束闭环：`packages/facet-kernel/src/capability-assembly.js` 能力声明/atom 支持可选 `ledgerId` 并进入 capability-set 快照（旧快照摘要保持兼容）；`lib/capability-runtime.js` 装配时把选定 atom 绑定到账本能力并要求 `ready`（未就绪 `RUNTIME_CAPABILITY_NOT_READY`、严格模式未绑定 `RUNTIME_CAPABILITY_NOT_BOUND`），输出 `persistentLayers.capability.ledger`；`saveRuntimeAssembly` 成功落库后幂等记录能力复用事件。
- 沙箱边界实际强制：新增 `lib/runtime-sandbox.js`（`sandbox-enforcement/1`）：macOS `sandbox-exec` 限制只允许写任务 cwd、临时目录与 agent 状态目录；`secrets=by-reference` 过滤环境凭证类变量并保留显式声明绑定；cwd 逃逸 workspaceRoot 报 `SANDBOX_CWD_ESCAPE`；网络白名单保持审计并如实标 `enforced=false`。`facet/cli/facet.js` 的 `openAcpSession` 在传入 sandbox 时真实包装 spawn command/args/env。
- 每回合自动审计 + 检查点 + 租约 + 幂等：`lib/harness-layer-store.js` 新增 `harness_runtime_executions/checkpoints/leases/turns` 四表及 CRUD；`facet/cli/work-session.mjs` 在打开会话时申请同会话租约（冲突派生确定性 `#lane-<8hex>` fork）、读取上次检查点注入 systemPrompt，并在 `attachRuntimeLifecycle` 中自动写执行审计、成功检查点、回合幂等（完成回合重复 task+prompt 返回持久结果不重跑；抛异常的失败回合不记为 completed）；`agent-runner/harness/acp.js` 在原生恢复降级回落 new 时标 `resumeDegraded/resumeError`，`packages/facet-kernel/src/work.js` 把恢复事实带入 facts/evidence。
- 可见面：`facet/harness-routes.js` 新增 `GET/POST /api/harness/runtime/executions`、`GET /api/harness/runtime/executions/:id`、`GET /api/harness/runtime/checkpoints|leases|turns`，overview 增 `runtimeExecutions/runtimeCheckpoints/runtimeLeases`；`facet/cli/spec-commands.mjs` 新增 `facet spec runtime executions|execution|checkpoints|leases|turns`；`facet/web/public/observability.html` 增运行执行/检查点卡片与表格、装配表增账本绑定/检查点/沙箱强制列。
- 探针与测试：新增 `scripts/probe-acp-sandbox.mjs`（真实 doubao ACP 在 sandbox-exec + env-allowlist 下完成 end_turn）；新增 `test/runtime-closure-pg.test.mjs`，扩展 `test/harness-runtime-pg.test.mjs` 与 `facet/observability-html.test.mjs`。
- 蓝图 v15 新增第十九条故事 `us-collab-runtime-enforcement-closure`，承载沙箱强制、账本绑定、运行审计/检查点/租约/幂等与降级恢复验收，并挂载本 change。

## Stories
- `us-collab-runtime-enforcement-closure` — 运行时沙箱强制、账本绑定与可恢复执行闭环（蓝图第十九条故事，挂载本 change）

## Impacts
- 代码：`lib/runtime-sandbox.js`（新增）、`lib/capability-runtime.js`、`packages/facet-kernel/src/capability-assembly.js`、`lib/harness-layer-store.js`、`facet/cli/facet.js`、`facet/cli/work-session.mjs`、`facet/cli/work-commands.mjs`、`facet/cli/spec-commands.mjs`、`facet/harness-routes.js`、`agent-runner/harness/acp.js`、`packages/facet-kernel/src/work.js`、`facet/web/public/observability.html`。
- 测试/探针：`test/runtime-closure-pg.test.mjs`（新增）、`test/harness-runtime-pg.test.mjs`、`test/acp-session-continuity.test.mjs`、`facet/observability-html.test.mjs`、`scripts/probe-acp-sandbox.mjs`（新增）。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v15、`docs/capability-runtime.md`、本 change `harness-contract.yaml`/`acceptance.yaml`/`specs/`。

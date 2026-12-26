---
stories: [us-collab-harness-memory-contract, us-collab-perspective-ledger]
---

# Change: facet-harness-memory-perspective

## Why
Multi-Harness 下记忆传递、维护与复用目前不够好：ACP 会话只有在岗位令牌下才挂 fd-memory MCP，CDP 桥明确不承载 mcpServers（cdp-bridge-no-mcp），没有统一的跨 harness 记忆地址/上下文包/写回契约；记忆写回散落在 collab-memory digest、handoff markdown 等路径，缺候选-回执-证据链与卫生指标。同时，长期迭代需要智能体按任务维度、全任务维度、单变更维度拥有同源但不同视角的消息源/知识视图，智能体之间的交互需要结构化而不是自由聊天。

## What Changes
- 新增 `lib/harness-memory-contract.js`（`harness-memory-contract/1`）：harness 无关地址 `hmem:<tenant>:<project>:<scope>`、harness 传输矩阵（ACP liveMcp+role token；CDP promptInjection+platformWriteback reason=cdp-bridge-no-mcp）、候选/回执 schema、确定性上下文包与 Markdown 渲染、预算裁剪、卫生/复用评估、跨 harness 召回一致性评测。
- 新增 `lib/perspective-ledger.js`（`perspective-ledger/1`）：all_tasks/task/change 三视角投影；结构化智能体交互 `agent-interaction/1`（request/offer/handoff/objection/decision/ack，decision/objection 强制 evidenceRefs，obligation 可查询/ack）。
- `lib/harness-layer-store.js` 增加 `harness_memory_entries/candidates/receipts` 与 `harness_agent_interactions` 表；支持候选→接受/拒绝→回执、同 subject supersede-not-delete、反馈计数、卫生与复用评估、跨 harness 评测、交互创建/ack/列表。
- `facet/cli/work-session.mjs` 接入 `resolveHarnessMemoryContextForTask`：所有 harness（含 CDP no-MCP）开工前注入同一地址/版本的记忆上下文包与写回契约（CDP 走 promptPrefix，ACP 走 systemPrompt）；`loadNarrativeContext` 默认开启 `withMemoryRetrieval`。
- `facet/harness-routes.js` 挂载 `/api/harness/*`（overview/contract/capabilities/memory/*/perspective/interactions）；`facet/cli/spec-commands.mjs` 接入 `facet spec memory|perspective|interaction`。
- `facet/web/public/observability.html` 新增 `#harness-layer` 面板展示规范契约、能力账本、记忆卫生、跨 harness 一致性、多视角交互；文档 `docs/multi-harness-memory.md`。
- 蓝图 v13 新增 us-collab-harness-memory-contract 与 us-collab-perspective-ledger；不新建第二套记忆库/消息账本，不引入 SQLite。

## Stories
- `us-collab-harness-memory-contract` — Multi-Harness 记忆契约
- `us-collab-perspective-ledger` — 多视角账本与结构化智能体交互

## Impacts
- 代码：`lib/harness-memory-contract.js`、`lib/perspective-ledger.js`、`lib/harness-layer-store.js`、`facet/harness-routes.js`、`facet/cli/work-session.mjs`、`facet/cli/spec-commands.mjs`、`facet/cli/facet.js`、`facet/index.js`、`facet/web/public/observability.html`。
- 测试：`test/harness-memory-contract.test.mjs`、`test/perspective-ledger.test.mjs`、`test/harness-layer-store-pg.test.mjs`、`test/harness-work-session-memory.test.mjs`、`test/harness-routes-pg.test.mjs`、`test/harness-spec-cli.test.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v13、`docs/multi-harness-memory.md`、本 change `harness-contract.yaml`/`acceptance.yaml`/`specs/`。
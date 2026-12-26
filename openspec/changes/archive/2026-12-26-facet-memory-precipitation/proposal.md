---
stories: [us-collab-memory-precipitation]
---

# Change: facet-memory-precipitation

## Why
Multi-Harness 记忆层已经具备 harness 无关地址、候选/写回回执、上下文包注入与卫生/召回评估，但运行时成功回合不会自动沉淀记忆，也没有记录“注入的记忆是否真的被复用”：候选只能靠手动 writeback，`used_count` 也只能靠手动反馈。缺少这条闭环，记忆层无法从真实迭代里自主积累，也无法判断哪些记忆被跨 harness 复用、复用成本是否被摊薄。

## What Changes
- 记忆沉淀纯核心：新增 `lib/memory-precipitation.js`（`memory-precipitation/1`、`memory-candidate-plan/1`、`memory-reuse-receipt/1`、`memory-precipitation-audit/1`）：从 `result.memoryProposals`/`memoryCandidates` 提取候选并补齐 `runtime-turn:<turnKey>`/`runtime-assembly:<assemblyId>` 证据与 source；按同地址 active 记忆/既有候选/回执给出 `adopt|reuse|merge|supersede|rejected` 复用优先计划；按 `(entryId, turnKey)` 生成确定性复用事件 `mue:<sha1[:24]>`；审计统计状态/推荐/种类分布、证据覆盖、复用率与回执计数。
- PG 候选扩展、复用事件与审计：`lib/harness-layer-store.js` 为 `harness_memory_candidates` 追加 `recommendation/matches/updated_at`，新增 `harness_memory_usage_events`；新增 `proposeMemoryCandidate`（只落 pending；active 相同内容复用并累证据；pending/rejected 合并证据不复活；同 subject 不同内容仅推荐 supersede）、`recordMemoryUsage`（幂等插入事件并仅首次递增 `used_count`，跨租户/不存在/非 active 跳过）、`listMemoryUsageEvents`、`memoryPrecipitationAudit`；`listMemoryCandidates` 支持 projectId/kind/recommendation 过滤；`writeMemoryCandidate` 修正 pending 重复写入 duplicate 标记。
- 运行时自动沉淀与复用回执：`facet/cli/work-session.mjs` 的 `attachRuntimeLifecycle` 在成功回合自动从 `result.memoryProposals` 生成 pending 记忆候选，并对注入的 memory context pack citations 记录 `(entryId, turnKey)` 幂等复用回执；摘要写入 `runtimeAudit.memoryCandidates/memoryReuse`、execution metadata 与 checkpoint state（`memoryCandidateIds/memoryReusedEntryIds`）；失败/幂等重放回合不沉淀不计数；失败不阻断成功回合。
- 可见面：`facet/harness-routes.js` 扩展 `GET /api/harness/memory/candidates` 过滤并在 overview 增加 `memory.candidates` 计数/recent/audit；`facet/cli/spec-commands.mjs` 增加 `memory audit`、`memory usage` 与 candidates 过滤参数；`facet/web/public/observability.html#harness-layer` 增加记忆候选 pill/卡片/表格。
- 能力种子与测试：`scripts/seed-harness-capabilities.mjs` 新增 4 个 ready 能力；新增 `test/memory-precipitation.test.mjs`、`test/memory-precipitation-pg.test.mjs`（真实 PG + HTTP + CLI + runtime lifecycle），扩展 `facet/observability-html.test.mjs` 与契约计数测试。
- 蓝图 v17 新增第二十一条故事 `us-collab-memory-precipitation`，承载运行时记忆自主沉淀、复用优先合并、复用回执与可见面验收。

## Stories
- `us-collab-memory-precipitation` — 运行时记忆自主沉淀、复用优先合并与复用回执闭环（蓝图第二十一条故事，挂载本 change）

## Impacts
- 代码：`lib/memory-precipitation.js`（新增）、`lib/harness-layer-store.js`、`facet/cli/work-session.mjs`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/web/public/observability.html`、`scripts/seed-harness-capabilities.mjs`。
- 测试：`test/memory-precipitation.test.mjs`（新增）、`test/memory-precipitation-pg.test.mjs`（新增）、`facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v17、`docs/spec-driven-harness.md`、`docs/capability-runtime.md`、`docs/multi-harness-memory.md`、本 change `harness-contract.yaml`/`acceptance.yaml`/`specs/` 与 `openspec/specs/harness-memory-precipitation/spec.md`。

---
stories: [us-collab-memory-conflict-resolution]
---

# Change: facet-memory-conflict-resolution

## Why
第八轮跨 harness 记忆传递默认以 skip 处理主体冲突，但冲突只留在一次导入运行的审计 item 里：没有收件箱、看不到双方快照，也没有显式的 keep/merge/accept 解决动作与 stale 防护。长期 Multi-Harness 迭代需要把冲突变成持久可治理对象，同时坚持不静默覆盖、不自动合并。本轮补齐“冲突快照收件箱 + 显式解决 + fail-closed stale/已解决校验”。

## What Changes
- 纯核心 `lib/memory-conflict.js`：
  - `buildMemoryConflictRecord`：冲突子以确定性 `mcf:<sha1[:20]>` 标识（覆盖 tenant/addressKey/bundleId/sourceEntryId/targetEntryId/排序后的 conflictEntryIds），校验 target active、同地址、双方 subject 一致，冻结 sourceItem 与 targetSnapshot/targetContentHash 以及 bundle/run/source 来源。
  - `planMemoryConflictResolution`：`memory-conflict-resolution/1` 只允许 open 冲突；动作 `keep_target`（条目不变）、`merge_evidence`（并集 evidenceRefs/tags 与 updatedAt，不改 title/body/confidence/contentHash）、`accept_source`（同地址同 subject active 全部 supersede，新建 active 条目并重置运行计数/pin/review，写 source.transfer 的 conflictId/resolvedBy provenance）；已解决报 `MEMORY_CONFLICT_ALREADY_RESOLVED`，目标消失/非 active/hash 变化报 `MEMORY_CONFLICT_TARGET_STALE`；生成 `mcr:<sha1[:20]>` 审计 ID。
  - `summarizeMemoryConflicts`：`memory-conflict-summary/1` 汇总 total/open/resolved/byResolution/bySourceHarness/byTargetScope/oldestOpenAt/oldestOpenAgeMs。
- PG 存储 `lib/harness-layer-store.js`：新增 `harness_memory_conflicts` 表；`runMemoryTransferImport` 在显式 apply 且 plan action=conflict 时于同一事务写入快照收件箱行（`ON CONFLICT DO NOTHING` 保证重放/重复导入同冲突不重复建行），compact item 追加 `conflictId`；新增 `getMemoryConflict`、`listMemoryConflicts`（默认 open，支持 resolved/all/runId/scope/limit）、`resolveMemoryConflict`（事务内锁冲突行与目标地址全部条目、写回条目与 conflict 解决审计）。
- 可见面：`facet/harness-routes.js` 新增 `GET /api/harness/memory/conflicts`、`GET /api/harness/memory/conflicts/:id`、`POST /api/harness/memory/conflicts/:id/resolve`；overview 新增 `memory.conflicts`（summary/total/open/recent/recentOpen）；`facet/cli/spec-commands.mjs` 新增 `memory conflicts` / `conflict` / `conflict-resolve`；`observability.html#harness-layer` 新增记忆冲突 pill、卡片与冲突表。
- 测试/规范：新增 `test/memory-conflict.test.mjs`（8 项纯测试）与 `test/memory-conflict-pg.test.mjs`（真实 PG/HTTP/CLI/overview 2 项）；扩展 `facet/observability-html.test.mjs` 与契约计数测试；蓝图 v22 新增第二十六条故事 `us-collab-memory-conflict-resolution`；能力种子新增 4 个 ready 能力；三份文档补章。

## Stories
- `us-collab-memory-conflict-resolution` — 记忆传递冲突收件箱与显式解决（蓝图第二十六条故事，挂载本 change）

## Impacts
- 代码：`lib/memory-conflict.js`（新增）、`lib/harness-layer-store.js`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/web/public/observability.html`、`scripts/seed-harness-capabilities.mjs`。
- 测试：`test/memory-conflict.test.mjs`（新增）、`test/memory-conflict-pg.test.mjs`（新增）、`facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v22、`docs/spec-driven-harness.md`、`docs/capability-runtime.md`、`docs/multi-harness-memory.md`、本 change 规范与 `openspec/specs/harness-memory-conflict-resolution/spec.md`。
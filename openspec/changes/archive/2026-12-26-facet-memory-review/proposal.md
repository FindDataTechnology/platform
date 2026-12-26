---
stories: [us-collab-memory-review]
---

# Change: facet-memory-review

## Why
记忆维护闭环已经能给出 expire/review 计划并做 dry-run/apply，但 review 动作没有后续处理入口：无法显式保留（keep）刷新校验时间、无法把长期规则固定（pin）防止自动过期、无法解除固定（unpin），也不能人工过期（expire）并留下可审计的决策记录。缺少评审层，维护计划仍然只是单向清理，无法承载用户对“长期沉淀规则”和“普通经验”的区分。

## What Changes
- 记忆评审纯核心：新增 `lib/memory-review.js`（`memory-review/1`）：`normalizeMemoryReviewInput` 校验 entryId 与 keep/pin/unpin/expire 决策；`planMemoryReview` 计算 active 条目的确定性迁移与审查字段；`buildMemoryReviewId` 生成 `mrev:<sha1[:20]>` 审计 ID；expired/superseded 条目拒绝评审。
- PG 评审存储：`lib/harness-layer-store.js` 为 `harness_memory_entries` 追加 `pinned/pinned_at/pinned_by/reviewed_at/reviewed_by/review_note` 列，新增 append-only `harness_memory_reviews` 表；新增 `reviewMemoryEntry`（事务内 FOR UPDATE、状态迁移、ON CONFLICT 幂等、返回 entry 与 duplicate）与 `listMemoryReviews`（tenant/project/entry/decision 过滤）。
- 维护策略与上下文包：`lib/memory-maintenance.js` 保护 pinned 条目不被自动 expire（老/低置信/闲置仍 keep），矛盾反馈升级为 `review`/`pinned_contradicted`；`reviewedAt` 计入最近活动，`never_reused_stale` 需同时满足 idle ≥ maxAgeDays，使 keep 从评审时间重新计算陈旧窗口；`lib/harness-memory-contract.js` 上下文包 pinned 优先排序并在 citation 暴露 `pinned`。
- 可见面：`facet/harness-routes.js` 新增 `GET/POST /api/harness/memory/reviews`，overview 新增 `memory.reviews`（pinned/total/recent/lastReview）并让 maintenance 计划行携带 pinned；`facet/cli/spec-commands.mjs` 新增 `memory review` / `memory reviews`；`facet/web/public/observability.html#harness-layer` 新增记忆评审/固定 pill、卡片、评审表与维护表 pinned 标记。
- 能力种子与测试：`scripts/seed-harness-capabilities.mjs` 新增 4 个 ready 能力；新增 `test/memory-review.test.mjs`、`test/memory-review-pg.test.mjs`（真实 PG + HTTP + CLI + overview），扩展 `facet/observability-html.test.mjs` 与契约计数测试。
- 蓝图 v19 新增第二十三条故事 `us-collab-memory-review`，承载记忆评审、固定保护与审计验收。

## Stories
- `us-collab-memory-review` — 记忆评审与固定（pin/keep/expire/unpin）生命周期闭环（蓝图第二十三条故事，挂载本 change）

## Impacts
- 代码：`lib/memory-review.js`（新增）、`lib/memory-maintenance.js`、`lib/harness-memory-contract.js`、`lib/harness-layer-store.js`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/web/public/observability.html`、`scripts/seed-harness-capabilities.mjs`。
- 测试：`test/memory-review.test.mjs`（新增）、`test/memory-review-pg.test.mjs`（新增）、`facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v19、`docs/spec-driven-harness.md`、`docs/capability-runtime.md`、`docs/multi-harness-memory.md`、本 change `harness-contract.yaml`/`acceptance.yaml`/`specs/` 与 `openspec/specs/harness-memory-review/spec.md`。

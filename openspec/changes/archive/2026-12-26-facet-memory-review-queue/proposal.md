---
stories: [us-collab-memory-review-queue]
---

# Change: facet-memory-review-queue

## Why
第六轮已经有单条评审（keep/pin/unpin/expire）与维护计划，但二者之间缺少运营层：维护计划给出 review/expire 动作后，没有排序队列、没有可解释的推荐决策，也无法对多条记忆做显式批量评审并审计。逐条调用既慢又容易漏项；而自动按推荐执行又会绕过“显式决策”。本轮补齐“只读队列建议 + 显式批量 apply”的中间层，并保持 fail-closed 与 append-only 审计。

## What Changes
- 纯核心 `lib/memory-review-queue.js`：
  - `recommendMemoryReviewDecision` 为每条维护动作给出确定性建议（expire/keep）与优先级（high/normal/low）及 `recommendationWhy`；
  - `buildMemoryReviewQueue` / `filterMemoryReviewQueue` 将维护计划中的 review/expire 动作整理成只读队列，附最近评审信息（lastReview*），按优先级→动作→矛盾数→空闲天数→entryId 排序并提供 priority/action/reason 过滤；
  - `normalizeMemoryReviewBatchInput` / `planMemoryReviewBatch` / `buildMemoryReviewBatchId` 校验批量请求（非空 ≤200、决策合法、entryId 唯一、全部 active 且同租户），生成顺序不敏感的确定性 `mrb:` 批次 ID 并给出逐条计划；任一无效项整批拒绝。
- PG 存储 `lib/harness-layer-store.js`：`harness_memory_reviews` 追加 `batch_id` 与索引；新增 `harness_memory_review_batches`（batch_id PK、tenant/project、apply、actor/note、summary/items/review_ids、created_at）；新增 `runMemoryReviewBatch`（dry-run 仅落批次运行记录；显式 apply 单事务内 FOR UPDATE 逐条更新条目并插入带 batch_id 的 append-only 评审行，幂等重放 duplicate=true，跨租户冲突 409）、`getMemoryReviewBatch`、`listMemoryReviewBatches`；`listMemoryReviews` 支持 `batchId` 过滤。
- 可见面：`facet/harness-routes.js` 新增 `GET /api/harness/memory/review-queue`、`GET/POST /api/harness/memory/review-batches`、`GET /api/harness/memory/review-batches/:id`，`GET /api/harness/memory/reviews` 支持 `batchId`；overview 新增 `memory.reviewQueue` / `memory.reviewBatches`；`facet/cli/spec-commands.mjs` 新增 `memory review-queue` / `review-batch` / `review-batches` 与 `memory reviews --batch`；`observability.html#harness-layer` 新增评审队列/评审批量 pill、卡片、队列表与批量运行表。
- 测试/规范：新增 `test/memory-review-queue.test.mjs`（4 项纯测试）与 `test/memory-review-queue-pg.test.mjs`（真实 PG/HTTP/CLI/overview 2 项）；扩展 `facet/observability-html.test.mjs` 与契约计数测试；蓝图 v20 新增第二十四条故事 `us-collab-memory-review-queue`；能力种子新增 4 个 ready 能力；三份文档补章。

## Stories
- `us-collab-memory-review-queue` — 记忆评审队列与批量治理（蓝图第二十四条故事，挂载本 change）

## Impacts
- 代码：`lib/memory-review-queue.js`（新增）、`lib/harness-layer-store.js`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/web/public/observability.html`、`scripts/seed-harness-capabilities.mjs`。
- 测试：`test/memory-review-queue.test.mjs`（新增）、`test/memory-review-queue-pg.test.mjs`（新增）、`facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v20、`docs/spec-driven-harness.md`、`docs/capability-runtime.md`、`docs/multi-harness-memory.md`、本 change 规范与 `openspec/specs/harness-memory-review-queue/spec.md`。

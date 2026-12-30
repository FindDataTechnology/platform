# Spec: harness-memory-review-queue

## Purpose
在维护计划与单条评审之间提供可运营的评审队列（只读建议）与批量评审（显式 dry-run/apply），让长期记忆治理可排序、可批量、可审计且 fail-closed，而不是自动执行推荐决策。

## Requirements

### R1 评审队列（memory-review-queue/1）
- `buildMemoryReviewQueue({actions, reviews, now})` 只接收维护计划中的 `review`/`expire` 动作，忽略 `keep`；每条输出 `queueId`（`mrq:<sha1[:20]>`，由 entryId/action/reason/pinned 决定）、entryId、标题/范围、action/reason、priority、recommendedDecision、recommendationWhy、复用反馈、固定标记与最近评审（lastReviewDecision/Actor/At）。
- 推荐决策确定性：`expire` 动作→expire/high；`pinned_contradicted` 且矛盾主导→expire/high，否则→keep/high；`contradicted_unverified`/`contradicted_pressure`→expire/high；`low_confidence` 成功>0→keep/normal，否则→expire/normal；`stale_idle` 有复用/成功→keep/normal，否则→expire/normal；其余 pinned→keep/normal、默认→keep/low。
- 排序：优先级 high→normal→low，action expire 先于 review，contradictedCount 降序，idleDays 降序，entryId 升序；summary 统计 total/highPriority/pinned/byReason/byAction/byPriority/byRecommendedDecision。
- `filterMemoryReviewQueue` 支持 priority/action/reason/limit 过滤并返回 `filteredTotal`。队列只读，不修改任何条目或评审记录。

### R2 批量输入与 fail-closed 规划（memory-review-batch/1）
- `normalizeMemoryReviewBatchInput` 要求 items 非空且 ≤200；每项 entryId 必填、decision ∈ keep/pin/unpin/expire；重复 entryId 抛出 `MEMORY_REVIEW_BATCH_DUPLICATE_ENTRY`；缺项/超限/决策非法分别显式报错；actor/note 作为缺省；items 按 entryId 排序用于确定性。
- `buildMemoryReviewBatchId` 生成 `mrb:<sha1[:20]>`，输入包含 tenant/project/apply/actor/note/at 与规范化 items（顺序不敏感）；apply 改变 batchId。
- `planMemoryReviewBatch` 对所有条目做整批校验并复用 `planMemoryReview` 生成逐条 patch/reviewId/fromStatus/toStatus/pinnedBefore/pinnedAfter/expireReason；任一条目缺失、跨租户或非 active 抛出错误，整批不产生任何写入。summary 给出 total/byDecision/pinnedAfter/expires。

### R3 PG 批次存储与事务 apply
- `harness_memory_reviews` 追加 `batch_id` 与 (tenant_id, batch_id, created_at) 索引；新增 `harness_memory_review_batches`（batch_id PK、schema、tenant_id、project_id、apply、actor、note、summary jsonb、items jsonb、review_ids jsonb、created_at）及 tenant 索引。
- `runMemoryReviewBatch`：默认 apply=false（dry-run），事务内校验全部条目并只持久化批次记录（items.applied=false、reviewIds=[]、summary.applied=0），不修改条目、不写评审行。
- apply=true：事务内按 entryId 升序逐条 `SELECT ... FOR UPDATE`，校验后统一更新 `harness_memory_entries` 并插入带 batch_id 的 append-only `harness_memory_reviews` 行（review_id ON CONFLICT DO NOTHING 幂等）；任一条失败回滚整批。相同 batchId 重放返回 duplicate=true 且不重复写评审行；同 batchId 属于其他租户返回 `MEMORY_REVIEW_BATCH_CONFLICT`（HTTP 409）。
- `getMemoryReviewBatch(batchId,{tenantId})` 按租户返回批次或 null；`listMemoryReviewBatches({tenantId,projectId,apply,limit})` 按 created_at DESC, batch_id ASC 返回；`listMemoryReviews` 支持 `batchId` 过滤。

### R4 可见面
- HTTP：`GET /api/harness/memory/review-queue`（tenant/project/scope/priority/action/reason/limit）返回 `queue`（含 summary/items/filteredTotal）；`GET /api/harness/memory/review-batches` 返回 batches（支持 projectId/apply/limit）；`GET /api/harness/memory/review-batches/:id` 返回批次详情，跨租户 404；`POST /api/harness/memory/review-batches` 接收 `{projectId, items:[{entryId,decision,note}], note, actor, apply, batchId}`，缺省 dry-run、`apply:true` 才写入；匿名访问 401，非法输入 400，缺失条目 404，批次冲突 409；`GET /api/harness/memory/reviews` 支持 batchId 过滤。
- overview：`memory.reviewQueue` 暴露 schema/summary/total/items(前20)/top；`memory.reviewBatches` 暴露 total/recent(前8)/lastBatch。
- CLI：`facet spec memory review-queue [--tenant] [--project] [--scope] [--priority] [--action] [--reason] [--limit]`；`memory review-batch --file <json>|--items '<json>' [--apply] [--actor] [--note] [--tenant] [--project]`；`memory review-batches [--tenant] [--project] [--apply] [--limit]`；`memory reviews --batch <batchId>`。
- 看板：`observability.html#harness-layer` 新增「评审队列」「评审批量」pill、卡片、评审队列表（条目/标题/动作/优先级与建议/复用反馈/最近评审）与批量运行表（批次/模式/操作者/决策分布/时间）；读不到时显式降级。

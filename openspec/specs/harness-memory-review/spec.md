# Spec: harness-memory-review

## Purpose
在 Multi-Harness 持久记忆层中提供可审计的评审决策（keep/pin/unpin/expire）：把维护计划输出的 review/expire 建议与长期规则固定纳入同一条显式决策链，既避免自动清理误删长期规则，也避免低质记忆因固定而永久污染上下文。

## Requirements

### R1 决策纯核心（memory-review/1）
- 只接受 `keep | pin | unpin | expire` 四种决策；缺少 entryId 返回 `MEMORY_REVIEW_ENTRY_REQUIRED`，未知决策返回 `MEMORY_REVIEW_DECISION_INVALID`。
- 仅 active 条目可评审；不存在返回 `MEMORY_ENTRY_NOT_FOUND`，非 active 返回 `MEMORY_REVIEW_ENTRY_NOT_ACTIVE`。
- `keep` 刷新 reviewedAt/reviewedBy/reviewNote 与 updatedAt，不改变 status/pinned 与 used/success 计数；`pin` 置 pinned=true 并记录 pinnedAt/By；`unpin` 清除 pinned 字段；`expire` 迁移 status=expired、expiredAt、expireReason=`review:manual` 并清除 pinned。
- `buildMemoryReviewId` 对同一 (entryId, decision, at, actor, note) 生成确定性 `mrev:<sha1[:20]>`，任一字段变化则 ID 改变。

### R2 PG 存储与 append-only 审计
- `harness_memory_entries` 追加 pinned/pinned_at/pinned_by/reviewed_at/reviewed_by/review_note 列；新增 `harness_memory_reviews` 表（review_id PK、tenant/project/entry、decision、from/to status、pinned_before/after、actor、note、created_at）及 tenant/entry 索引。
- `reviewMemoryEntry` 在事务内 `SELECT ... FOR UPDATE`，按纯核心计划更新条目并插入评审记录（ON CONFLICT DO NOTHING 幂等，重复同参数返回 duplicate=true）；跨租户/不存在条目返回 `MEMORY_ENTRY_NOT_FOUND`，绝不删除或重写条目正文。
- `listMemoryReviews` 支持 tenant/project/entry/decision 过滤，按 createdAt DESC、reviewId ASC 排序。

### R3 维护策略与上下文包语义
- pinned active 条目不会进入自动维护 `expire`：老的/低置信/闲置的 pinned 条目保持 keep；存在任何矛盾反馈的 pinned 条目进入 `review`/`pinned_contradicted`（附 pinned=true），等待人工 keep/unpin/expire。
- `reviewedAt` 参与最近活动计算；`never_reused_stale` 仅当 age ≥ maxAgeDays、idle ≥ maxAgeDays 且 usedCount=0、successCount=0 时触发，因此 keep 后从评审时间重新计算陈旧窗口，unpin 后条目在陈旧窗口结束时恢复可过期资格。
- 上下文包按 pinned 优先排序（其余沿用 confidence/updatedAt/entryId 确定性顺序），citation 暴露 `pinned` 布尔值；未固定条目排序保持既有行为。

### R4 可见面
- `GET /api/harness/memory/reviews` 支持 entryId/decision/limit 过滤并返回 pinned 计数与 reviews；`POST /api/harness/memory/reviews` 接收 entryId/decision/note，返回 memory-review/1 决策结果与更新后的 entry；匿名访问 401，非法决策 400，跨租户条目 404。
- `GET /api/harness/overview` 的 `memory.reviews` 返回 schema/pinned/total/recent/lastReview；`memory.maintenance.plan` 的 actions 与 summary 带 pinned 信息。
- CLI `facet spec memory review --entry <id> --decision keep|pin|unpin|expire [--note] [--actor] [--tenant]` 与 `facet spec memory reviews [--entry] [--decision] [--limit] [--tenant]` 输出 JSON 与 PG 一致。
- `observability.html#harness-layer` 展示记忆评审/固定 pill、卡片、评审表（决策/状态/固定变化/操作者备注/时间）与维护表 pinned 标记；读不到时显式降级。

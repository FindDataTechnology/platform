# bench-observation-fact-snapshot-evidence Specification

## Purpose

锁定 bench-observation 蓝图 `us-bench-obs-unified-fact-snapshot` 两条验收场景的只读证据口径：事实幂等不重复计数、迟到重算追加 revision n+1 且旧 revision 仍可查（acc-bench-obs-fact-1）；有效分母为 0 时 `value=null`、`quality.status=no_denominator` 且带具名 `quality_gap_code`（acc-bench-obs-fact-2）。证据以真实知验台内核读面 `/api/v1/obs/snapshots`（经薄客户端 + `lib/bench-obs-snapshot-trace.js` 可追溯校验）与真实 `bench_obs` 库只读事务（`scripts/test-bench-obs-stories.mjs`，在只读事务内设置 `bench_obs.tenant_id` RLS 上下文）为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: acc-bench-obs-fact-1 以事实唯一约束与多 revision 追加保留为证据

`scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-1` SHALL 在带 `bench_obs.tenant_id` 上下文的只读事务与 30 天读面窗口上核验：`obs_fact_events` 非空、`(tenant_id,event_id)` 重复组为 0 且唯一约束存在；同一 `snapshot_id` 的 revision 从 1 连续且相邻 revision 值有变化、旧 revision 仍可查；读面快照全部可追溯且存在 revision>1。

#### Scenario: 事实幂等且重算追加新 revision、旧 revision 仍可查

- **WHEN** 运行 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-1`（探针只读设置 `bench_obs.tenant_id` 后查询 `bench_obs` 库并读取 `/api/v1/obs/snapshots`，不写任何表）
- **THEN** 退出 0 并输出 `pass us-bench-obs-unified-fact-snapshot.acc-bench-obs-fact-1`：读面窗口内快照全部可追溯且存在 revision>1 的重算快照；`obs_fact_events` facts>0、重复组=0、唯一约束在；存在同一 `snapshot_id` 的连续 revision 链且相邻值不同、旧 revision 与旧值仍可查

### Requirement: acc-bench-obs-fact-2 以 no_denominator 全 null 与具名 gap code 为证据

`scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-2` SHALL 核验 `bench_obs` 库与读面窗口内 `quality.status='no_denominator'` 的快照：`value` 全部为 null（不得为 0 或伪造百分比）、每条至少带一个具名 `quality.gaps[].code`、读面解释记录暴露非空 `quality.quality_gap_code`。

#### Scenario: 分母为 0 时诚实留空并带具名 gap code

- **WHEN** 运行 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-unified-fact-snapshot --scenario acc-bench-obs-fact-2`
- **THEN** 退出 0 并输出 `pass us-bench-obs-unified-fact-snapshot.acc-bench-obs-fact-2`：库内存在 `no_denominator` 快照，非 null `value` 计数为 0、缺具名 gap code 计数为 0；读面窗口内 `no_denominator` 快照全部 `value=null` 且 `quality_gap_code` 非空

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-observation-fact-snapshot-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景并指向可复跑探针；`product-blueprints/bench-observation.yaml` 的 `us-bench-obs-unified-fact-snapshot` MUST 在 `links.changes` 登记 `bench-observation-fact-snapshot-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-observation-fact-snapshot-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench-observation.yaml`
- **THEN** 前者输出 `bench-observation-fact-snapshot-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench-observation.yaml: OK — 5 story(ies), version 3` 且 strict 通过（exit 0）
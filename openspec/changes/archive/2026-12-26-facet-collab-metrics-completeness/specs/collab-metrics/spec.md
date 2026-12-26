## ADDED Requirements

### Requirement: 验证后退回与重开返工率

系统 SHALL 从 tide 数据库读取窗口内 `public.wave_reviews`（`verdict=pass|block`）与 `public.task_events JOIN public.task_ledger` 的 `task.rework`/`task.wave_reopened`/`task.forced_redo` 事件。以每个 change 首次 `verdict=pass` 时间作为验证通过，其后同一 change 再出现 `block` 或 reopened/rework 事件 MUST 计入返工分子；分母 MUST 为窗口内首次 pass 的 change 数。无 `wave_reviews` 源 MUST 返回 `value:null, reason:"tide_review_records_unavailable"`；无已验证 change MUST 返回 `value:null, reason:"no_verified_iterations"`；不得把验证前的 block/reopen 计入分子。

#### Scenario: 仅验证后 block/reopen 计返工
- **WHEN** 窗口内 c1 先 pass 后 block、c2 仅 pass、c3 仅 block 且窗口内还有 c3 的 rework 事件
- **THEN** `iteration_rework_rate=1/2=0.5`，`sourceCounts.passedChanges=2`、`blockedAfterPass=1`；无 pass 记录时显式 null

### Requirement: Token 账本与单次验证通过变更成本

系统 SHALL 在共享 PostgreSQL 5432 facet 库提供 `collab_token_ledger`（entry_id 主键、tenant_id、change_id、tokens、input_tokens、output_tokens、model、harness、source、evidence_ref、actor、metadata、recorded_at 等），并在共享存储提供幂等记录与按租户查询。`cost_per_verified_change_tokens` MUST 只汇总归属到窗口内已验证 change（`tide.changes` archived+landed_sha 或 `wave_reviews` pass）的 token 账本条目为分子、窗口内已验证 change 数为分母；无账本条目 MUST 返回 `value:null, reason:"no_token_ledger_entries"`，不得伪造 token 数；`sourceCounts` MUST 暴露 entries/coveredEntries/uncoveredEntries/verifiedChanges/coveredVerifiedChanges/totalTokens。

#### Scenario: 仅归属已验证 change 的 token 进入分子
- **WHEN** 窗口内 3 个已验证 change，账本含 c1=100、c2=200 与未验证 change=999
- **THEN** 指标值为 (100+200)/3=100，`uncoveredEntries=1`；账本为空时显式 null

### Requirement: 跨租户隔离审计账本与护栏

系统 SHALL 提供 `collab_tenant_isolation_audits`（audit_id、tenant_id、scope、probes、leaks、details、actor、ran_at）与真实隔离审计：在单个 PostgreSQL 事务内为被审计租户与临时 peer 租户向 `collab_memory_entries`/`collab_memory_retrievals`/`collab_token_ledger` 写入 synthetic 行，验证租户过滤查询 own 可见且 foreign 不可见后 `ROLLBACK`，不得残留任何探针行；每次审计 6 probes（3 表 × 双方）。`cross_tenant_leak_incidents` MUST 汇总窗口内审计账本 leaks；窗口内无审计 MUST 返回 `value:null, reason:"no_tenant_isolation_audits"`，不得把无审计伪造成 0。

#### Scenario: 事务探针隔离审计落账且无审计显式 null
- **WHEN** 对默认租户执行 `facet collab-metrics tenant-audit` 并重新计算指标；另构造无审计窗口
- **THEN** 审计返回 `probes=6, leaks=0`，探针行在事务回滚后为 0 条，审计账本新增 1 行且指标值为 0；无审计窗口指标值为 null 且原因 `no_tenant_isolation_audits`

### Requirement: 活跃叙事隐式未读游标与 Goal Loop 真实样本

`unread_age_p95_hours` MUST 对已有 `work_narrative_reads` 显式游标的叙事按游标计算；对无读游标的 `active|blocked` 叙事 MUST 以默认读者 `owner@local`、`lastSeq=0` 作为隐式未读游标计入（不伪造已读），completed 叙事与已有显式游标叙事不得重复计入。`goal_round_verified_rate` 与 `human_intervention_rate` MUST 仍按 `goal_rounds` 已关闭轮次计算；真实 `facet goal declare/tick` + `local_green` + `ci_green` 关闭的轮次 MUST 产出非空样本，无已关闭轮次 MUST 显式 null（`no_closed_goal_rounds`）。

#### Scenario: 隐式未读与真实 Goal round 可核对
- **WHEN** 窗口内存在 1 条已读 active 叙事、1 条无游标 blocked 叙事与 1 条 completed 叙事；并通过 CLI 关闭一个 verified Goal round
- **THEN** 未读时长仅计入无游标 blocked 叙事；`goal_round_verified_rate` 与 `human_intervention_rate` 有真实非空值，`sourceCounts` 暴露 implicitReaders 与已关闭轮次

### Requirement: Token 与隔离审计 HTTP / CLI 入口

系统 SHALL 提供 `POST/GET /api/collab-metrics/token-ledger` 与 `POST /api/collab-metrics/tenant-audit`，以及 `facet collab-metrics token-record|token-list|tenant-audit` CLI。匿名 MUST 401、缺 PG 503、非法 token/缺 changeId 400、跨租户 403；token 写入 MUST 幂等并记录 actor，审计执行 MUST 落账 collab_tenant_isolation_audits 并返回 persisted 信息。

#### Scenario: 写入查询 token 账本并执行审计
- **WHEN** 通过 HTTP 或 CLI 为租户写入一条 token 记录、重复写入、读取列表、尝试跨租户读取与负数 token 写入，并执行 tenant-audit
- **THEN** 首次创建成功、重复写入幂等；列表只返回本租户记录；跨租户 403、负数 400；审计返回 probes/leaks 与 persisted.created

## ADDED Requirements

### Requirement: AI 提议能力候选与复用优先判重

系统 SHALL 提供 `capability-candidate/1` 候选模型：候选身份由 `tenantId+projectId+kind` 与归一化 `name` 确定性生成（`candidateId=cand:<16hex>`），MUST 校验 kind 在能力账本允许范围、name 非空、至少一条 evidenceRef；候选状态只允许 `proposed|promoted|rejected`。提议候选时系统 MUST 在同租户能力账本上做 reuse-first 判重并返回 `ledgerMatches` 与 `recommendation=reuse|merge|adopt`：精确或高相似既有 ready 能力给 `reuse`，同名 draft/deprecated 能力给 `merge`，否则 `adopt`。同一身份候选重复观测 MUST 幂等合并去重后的 evidenceRefs/sourceRefs/tests/tags，不产生第二行，且 MUST NOT 改变已 `promoted`/`rejected` 候选的决策；对已晋升候选重复观测应保持 `reuse` 建议并继续累积证据。

#### Scenario: 重复观测合并证据且复用优先

- **WHEN** 同一 tenant+project 下重复提议同 kind+name 候选，同时账本存在 ready/draft 相似能力
- **THEN** 首次创建返回 `created=true/duplicate=false`；重复提议返回 `created=false/duplicate=true` 且仍是同一 candidateId、evidenceRefs 去重累积、tests/sourceRefs 合并；已有 ready 相似能力输出 `recommendation=reuse` 与 ledgerMatches，同名 draft 输出 `merge`，无匹配输出 `adopt`；kind/name/evidence 非法 fail-closed

### Requirement: 显式晋升与拒绝闭环（禁止自动 ready）

自动沉淀、HTTP/CLI propose 与运行时提议 MUST 只产生/更新 `proposed` 候选，MUST NOT 直接写入 ready 能力。唯一晋升路径为显式 `promote`，MUST 委托能力账本的 `normalizeCapability` 校验 `contract`、`tests`、`sourceRefs`（缺失分别报 `CAPABILITY_CONTRACT_MISSING`/`CAPABILITY_TESTS_MISSING`/`CAPABILITY_SOURCE_MISSING`），通过后 MUST 将账本能力置为 `ready` 并把候选更新为 `promoted` + `promotedCapabilityId`（重复 promote 幂等返回 `alreadyPromoted=true`）。`reject` MUST 保存拒绝原因与操作者审计，被拒候选晋升 MUST 报 `CAPABILITY_CANDIDATE_REJECTED`，对已晋升候选拒绝 MUST 报 `CAPABILITY_CANDIDATE_ALREADY_PROMOTED`。晋升能力 metadata MUST 保留 `origin=capability-candidate`、`candidateId` 与去重后的 `evidenceRefs`。

#### Scenario: 缺证据不能晋升、完整证据晋升 ready 且决策不可误改

- **WHEN** 对缺 tests/sourceRefs/contract 的候选、带完整证据的候选以及被拒候选分别调用 promote/reject
- **THEN** 缺证据晋升分别报对应 CAPABILITY_*_MISSING；完整候选晋升后候选 status=promoted、账本能力 status=ready 且 metadata.candidateId/evidenceRefs 保留；重复 promote 幂等 alreadyPromoted=true；被拒候选 status=rejected 且再晋升报 CAPABILITY_CANDIDATE_REJECTED；已晋升候选 reject 报 CAPABILITY_CANDIDATE_ALREADY_PROMOTED

### Requirement: 运行时成功回合自动沉淀可追溯候选

work-session 的 runtime lifecycle SHALL 在成功回合并完成回合账本/执行审计/检查点写入时，自动从运行时装配未绑定账本的 atom（`persistentLayers.capability.ledger.unbound`）与 turn result 的结构化 `capabilityProposals`/`capabilityCandidates` 提取候选并调用候选队列提议。候选证据 MUST 至少包含 `runtime-turn:<turnKey>` 与 `runtime-assembly:<assemblyId>`，并保留可用的 changeId/taskId/sessionId；候选沉淀摘要 MUST 写入 `runtimeAudit.capabilityCandidates`、execution metadata 与 checkpoint state（candidate IDs）。候选沉淀失败 MUST NOT 阻断成功回合；抛异常/失败回合与已完成回合的幂等重放 MUST NOT 重复沉淀。

#### Scenario: 成功回合自动出现 unbound 与 result proposal 候选

- **WHEN** 真实 PG 下以带 unbound atom 的 capabilitySet 打开 work-session 并成功执行一回合，turn result 含 capabilityProposals，随后以不同 task 再执行一回合
- **THEN** 第一回合自动产生两条 proposed 候选且 runtime execution metadata、checkpoint state 与 runtimeAudit 记录摘要/候选 ID；候选 sourceKind 分别为 runtime-unbound/runtime-proposal，evidenceRefs 含 runtime-turn 与 runtime-assembly；第二回合不新增候选行而是以 duplicate 合并证据；失败或幂等重放回合不新增候选

### Requirement: 能力候选可见面与租户隔离

系统 SHALL 在共享 PostgreSQL facet 库维护 `harness_capability_candidates` 表，并通过 HTTP/CLI/overview/看板暴露候选读面：`GET/POST /api/harness/capability-candidates`、`GET /api/harness/capability-candidates/:id`、`POST /:id/promote`、`POST /:id/reject`；`overview.capabilityCandidates` 含 total/proposed/promoted/rejected/byRecommendation/recent/audit；`facet spec capability candidates|candidate|propose|promote|reject`；`observability.html#harness-layer` 能力候选 pill/卡片/表格。未认证请求 MUST 返回 401；非平台管理员跨租户读取/修改候选 MUST 返回 403；候选列表/审计 MUST 按 tenant/project 过滤。

#### Scenario: HTTP/CLI/overview/看板候选读面与租户隔离

- **WHEN** 真实 PG 与 Express 路由启动后匿名访问、跨租户读取详情、POST 提议/重复提议、promote/reject，并调用 CLI 与 overview/看板
- **THEN** 匿名 401、跨租户 403；POST 首次 201、重复 200 duplicate=true；列表/audit 反映 proposed/promoted/rejected；CLI 输出与 PG 一致；overview.capabilityCandidates 与 observability.html 能力候选 pill/卡片/表格展示计数/推荐/证据/状态

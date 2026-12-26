# Multi-Harness 记忆契约与多视角账本

> schema：`harness-memory-contract/1` · `harness-memory-candidate/1` · `harness-memory-writeback-receipt/1` · `harness-memory-health/1` · `harness-memory-eval/1` · `perspective-ledger/1` · `agent-interaction/1`
> 代码：`lib/harness-memory-contract.js`、`lib/perspective-ledger.js`（纯规则）、`lib/harness-layer-store.js`（共享 PG）、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/cli/work-session.mjs`、`facet/web/public/observability.html`
> OpenSpec：`openspec/changes/facet-harness-memory-perspective/`（归档后合并进 `openspec/specs/harness-memory-perspective/spec.md`）

## 1. 问题与边界

Multi-Harness 下不同 harness 的记忆能力并不对等：

- **ACP**（`doubao-acp` / `claude` / `codex` 等）：可在岗位令牌下挂实时 fd-memory MCP，同时收到 systemPrompt 记忆包；
- **CDP**（`doubao-cdp`）：桥明确不承载 `mcpServers`（`cdp-bridge-no-mcp`），必须走 prompt 注入；写回走平台候选/回执 API；
- **未知 harness**：统一 fallback 为 prompt 注入 + 平台写回。

因此本层把「记忆」做成 harness 无关的契约：同一 `hmem:<tenant>:<project>:<scope>` 地址在不同 harness 下得到同一版本、同一记忆选择与引用，只有 `transport` 元数据不同；写回统一经过候选 → 回执 → 条目；卫生与复用按真实存储行计算。复用共享 PG 实例（`facet` 库逻辑隔离，无 SQLite 回退），不新建第二套数据库或聊天系统。

## 2. 记忆地址与传输矩阵

```js
memoryAddress({ tenantId, projectId, scope })
// → { key: "hmem:<tenant>:<project>:<scope>", ... }；harness 不进 key
```

| harness | liveMcp | promptInjection | platformWriteback | requiresRoleToken | reason |
| --- | --- | --- | --- | --- | --- |
| `doubao-acp` / `claude` / `codex` / `acp` | true | true | true | true | `mcp-when-role-token-plus-prompt-pack` |
| 含 `cdp` 的 harness | false | true | true | false | `cdp-bridge-no-mcp` |
| 未知/空 | false | true | true | false | `unknown-harness-prompt-fallback` / `prompt-fallback` |

## 3. 候选、回执与条目（写回契约）

- 候选 `normalizeMemoryCandidate`：
  - `kind`: `fact|decision|experience|risk|open_question|handoff`
  - 必填 `title`、`body`、`evidenceRefs`（缺失报 `MEMORY_EVIDENCE_MISSING`）；`source` 记录 harness/role/agentId/changeId/narrativeId/taskId/roundId；
  - 产出确定性 `candidateId` 与 `contentHash`（同地址同内容重复写回幂等返回同一回执）。
- 接受候选：生成 `accepted` 回执（`MEMORY_WRITEBACK_ACCEPTED`）与 `active` 条目；同地址同 `subject` 的新证据候选会 **supersede** 旧 active 条目（旧行保留，状态 `superseded`，记录 `supersedes` 链），不静默删除、不出现同 subject 双 active。
- 拒绝候选：只产 `rejected` 回执（`MEMORY_WRITEBACK_REJECTED`），不进入上下文包。
- 反馈：`recordMemoryFeedback(entryId, outcome)`，`outcome ∈ used|success|contradicted`，计数进入复用/卫生指标。
- 写回检查点：`round_end` / `gate` / `archive`；HTTP `POST /api/harness/memory/candidates`，CLI `facet spec memory writeback`。

## 4. 上下文包与 work-session 注入

`buildMemoryContextPack` 对同一地址/预算/角色产出确定性包：

- `version = sha1({addressKey, role, memories[str], capabilities[str], narratives[str]})` 前 16 位；
- `sections` / `citations` / `capabilities`（ready，按复用次数）/ `narratives`；
- `budget {tokenBudget, estimatedTokens, dropped, trimmed}`：按字符预算裁剪并显式标记；
- `writebackContract {checkpoints, requiredFields, api, cli}`。

`renderMemoryContextMarkdown(pack)` 渲染 prompt 文本（含地址、version、当前 harness 传输说明、相关记忆、可复用能力、关联叙事与写回契约）。

`openWorkHarnessSession`（`facet/cli/work-session.mjs`）：

1. `resolveHarnessMemoryContextForTask` 默认开启（`FACET_WORK_MEMORY_CONTEXT=0` 关闭；`FACET_WORK_MEMORY_TOKEN_BUDGET` 默认 1200）；
2. tenant/project 取自 cardInput、`FACET_HARNESS_TENANT_ID`/`FACET_HARNESS_PROJECT_ID` 或 `default`；scope 偏好 `cardInput.memoryScope`，否则 `task:<taskId>` / `task:<narrativeId>` / `project`；
3. 把 markdown 追加到既有 capabilitySet/narrative/pack persona 之后，`combinedSystemPrompt` 用于 ACP，`promptPrefix` 用于 CDP/其他 harness —— CDP 的 `mcpServers` 保持为空但 prompt 中拥有同一记忆包，不伪报 MCP 已挂载；
4. 返回 `harnessMemory` 摘要（address/version/harness transport/budget/citations/capabilities）；失败不阻断会话；
5. `loadNarrativeContext` 默认开启 `withMemoryRetrieval`（`FACET_WORK_NARRATIVE_MEMORY_RETRIEVAL=0` 关闭）。

## 5. 卫生、复用与跨 harness 评测

`evaluateMemoryHygiene` 仅基于真实存储行计算：

- 规模：`totalEntries`、`active`、`superseded`、`expired`；
- 卫生：`duplicateGroups/duplicateEntries/duplicateRate`、`stale/staleRate`（默认 30 天未复验或 90 天过期）、`uncited/uncitedRate`、`hygieneScore`；
- 复用：`entriesUsed`、`reuseRate`、`usedCount`、`successCount`、`successRate`、`contradictedCount`、`contradictionRate`；
- 写回：`candidates`、`receipts`、`accepted`、`rejected`、`pending`、`candidateReceiptCoverage`、`acceptanceRate`。

`evaluateCrossHarnessRecall` 对同一地址为多个 harness 构建上下文包，比较 `citations[].entryId` 与 `version`；输出 `perHarness[]`、`consistent`、`checked`、`mismatched`、`recalledMemoryIds`。

## 6. 单账本多视角投影

`lib/perspective-ledger.js` 投影同一批叙事事件与结构化交互：

- `all_tasks`：任务列表（`narrativeSummary`，含 objective/status/phase/decisions/blockers/openQuestions/pendingInteractionCount）、按待处理交互排序、`summary` 与最近 30 条交互；
- `task`：按 `narrativeId` 取单任务视角，返回 `task` + 关联 `interactions`；找不到抛 `PERSPECTIVE_NOT_FOUND`（不伪造数据）；
- `change`：按 `changeId` / `change:<id>` 定位 change 叙事或交互，缺失时返回 `status:"unknown"` 的诚实空壳（不编造事件）；
- `renderPerspectiveMarkdown` 输出人读 Markdown。

`Work Narrative` 的事件 envelope 保持原样，本层只读消费，不修改旧事件结构。

## 7. 结构化智能体交互（`agent-interaction/1`）

- `intent`: `request|offer|handoff|objection|decision|ack`
- 必填 `from`、`summary`；`decision`/`objection` 必须带 `evidenceRefs`，缺失报 `INTERACTION_EVIDENCE_MISSING`；
- 可带 `to`、`narrativeId`、`changeId`、`taskId`、`obligation`（assignee/assigneeRole/dueBy/dueAt/note）、`details`；
- 默认状态：`ack` → `acked`（写入 `ackedAt`），`decision` → `resolved`，其余 → `open`；
- 存储：`harness_agent_interactions`（共享 PG）；
- 读面：`GET/POST /api/harness/interactions`、`POST /api/harness/interactions/:id/ack`；`facet spec interaction list|post|ack`；`GET /api/harness/perspective?scope=...&target=...&format=md|json`。

## 8. 数据表（共享 PG `facet`）

| 表 | 用途 |
| --- | --- |
| `harness_capabilities` | 能力账本（契约、所有者、版本、标签、源码/测试证据、状态、metadata） |
| `harness_capability_reuse_events` | 复用事件（changeId、outcome、evidenceRef、actor、note） |
| `harness_memory_candidates` | 记忆写回候选（地址、subject、contentHash、状态、sourceHarness） |
| `harness_memory_receipts` | 候选中介回执（accepted/rejected、code、entryId、reason） |
| `harness_memory_entries` | 有效/被替换记忆条目（supersedes 链、证据、反馈计数） |
| `harness_agent_interactions` | 结构化智能体交互（intent、from/to、obligation、evidence、status/ackedAt） |

## 9. API / CLI / 看板

- HTTP（均要求认证；跨租户 403；缺 PG 503）：
  - `GET /api/harness/overview`
  - `GET/POST /api/harness/memory/candidates`、`POST .../:id/accept|reject`
  - `GET /api/harness/memory/entries`、`POST .../:id/feedback`
  - `GET /api/harness/memory/health`
  - `GET /api/harness/memory/context-pack?format=json|markdown`
  - `GET /api/harness/memory/eval`
  - `GET /api/harness/perspective`、`GET/POST /api/harness/interactions`、`POST .../:id/ack`
- CLI：`facet spec memory writeback|candidates|accept|reject|entries|feedback|health|context|eval`、`facet spec perspective`、`facet spec interaction list|post|ack`。
- 看板：`observability.html#harness-layer` 的「记忆卫生/写回回执覆盖/跨 harness 同源召回/结构化智能体交互」区。

## 10. 测试与实测

- 纯函数：`test/harness-memory-contract.test.mjs`、`test/perspective-ledger.test.mjs`
- PG 集成：`test/harness-layer-store-pg.test.mjs`
- work-session 跨 harness 注入：`test/harness-work-session-memory.test.mjs`
- HTTP 路由：`test/harness-routes-pg.test.mjs`；CLI 冒烟：`test/harness-spec-cli.test.mjs`
- 看板静态：`facet/observability-html.test.mjs`

**2026-12-26 本轮实测**：
- 真实 PG + Express HTTP：`test/harness-routes-pg.test.mjs`、`test/harness-layer-store-pg.test.mjs`、`test/harness-spec-cli.test.mjs` 全绿（含未认证 401、跨租户 403、缺 PG 503、候选回执、supersede、卫生、跨 harness 召回、交互 ack）。
- work-session 真实注入：`test/harness-work-session-memory.test.mjs` 验证 CDP 桥（`liveMcp=false`, `reason=cdp-bridge-no-mcp`）收到 `promptPrefix` 记忆包，ACP 收到同一 `systemPrompt` 记忆包；同一地址 `hmem:<tenant>:<project>:<scope>` 的包版本与 citations/capabilities 完全一致。
- 运行树 broker 真实写入：`POST /api/harness/memory/candidates` 写入 2 条带证据决策（receipt `MEMORY_WRITEBACK_ACCEPTED`），`POST /api/harness/interactions` 建立 request→ack 与 decision→resolved 2 条结构化交互；`facet spec memory feedback` 记录 used/success 后，`GET /api/harness/overview` 返回 `memory.health.active=2`、`hygieneScore=1`、`candidateReceiptCoverage=1`、`reuse.usedCount=2`、`reuse.successRate=1`，`memory.recall.consistent=true`（doubao-acp / doubao-cdp 同版本）。
- 看板真实渲染：`observability.html#harness-layer` 显示记忆卫生 100.0%、写回回执覆盖 100.0%、跨 harness 一致（2 harness）、结构化智能体交互 2 条（1 open）；Playwright 渲染无 pageerror，截图见交付 `harness-layer-board.png`。
## 相关

- 记忆层是持久层；运行时按 capability-set 装配临时沙箱：`docs/capability-runtime.md`。

## 11. 第二轮补强：跨进程检查点与降级恢复（2026-12-26）

- 每个成功 turn 自动写 `harness_runtime_checkpoints`（按 tenant/project/sessionKey/harness）；下次同 sessionKey 打开会话时，`work-session.mjs` 会把上次检查点摘要（lastPromptSummary/lastOutputSummary/attempts/resumed/resumeDegraded）追加到 systemPrompt，实现跨进程持久上下文兜底。
- 原生 ACP `session/load`/`session/resume` 不支持或失败而回落 `session/new` 时，结果与审计显式带 `resumeDegraded=true` 与 `resumeError`，不假装从未执行；`packages/facet-kernel/src/work.js` 将恢复事实写入 facts/evidence。
- 同 `tenant+project+sessionKey+harness` 并发会话通过 `harness_runtime_leases` 保证单写者；竞争会话派生确定性 `#lane-<8hex>` sessionKey（`sessionLane="fork"`、`lease.contendedBy` 指向 base holder），避免互相覆盖记忆/检查点。
- 回合幂等账本 `harness_runtime_turns`：相同 task+prompt 且已完成（fingerprint 一致）的回合重放持久结果、不重复副作用；异常/失败回合不会写成 completed。
- 运行执行审计 `harness_runtime_executions` 与读面：HTTP `/api/harness/runtime/executions|checkpoints|leases|turns`、CLI `facet spec runtime executions|execution|checkpoints|leases|turns`、看板 `#harness-layer` 运行执行/检查点表。

## 12. 第四轮补强：运行时记忆自主沉淀与复用回执（2026-12-26）

- 写回候选扩展：`lib/memory-precipitation.js`（`memory-precipitation/1`）从成功回合 `memoryProposals` 提取 pending 候选（补 runtime-turn/runtime-assembly 证据），按同地址 active 条目/候选/回执给出 adopt/reuse/merge/supersede/rejected 建议并合并证据；绝不自动 accept，显式 accept 仍生成既有写回回执。
- 复用回执：注入到运行时上下文包的 active 记忆在成功回合记录 `memory-reuse-receipt/1`（`mue:<sha1(entryId,turnKey)[:24]>`，证据 `runtime-turn:<turnKey>`），同回合/幂等重放不重复递增 `used_count`，跨租户/不存在/非 active 跳过；失败回合不沉淀、不计数。
- PG 与可见面：`harness_memory_candidates` 扩展 recommendation/matches/updated_at，新增 `harness_memory_usage_events`；HTTP `GET /api/harness/memory/candidates` 支持 projectId/kind/recommendation/status 过滤，overview `memory.candidates.audit` 暴露复用率与回执；CLI `facet spec memory audit|usage`；看板 `observability.html#harness-layer` 记忆候选 pill/卡片/表格。
- 测试：`test/memory-precipitation.test.mjs`、`test/memory-precipitation-pg.test.mjs`（真实 PG/HTTP/CLI/runtime lifecycle）与 `facet/observability-html.test.mjs`。

## 13. 第五轮补强：记忆效果反馈与维护治理（2026-12-26）

- 成功回合复用注入记忆的 `memory-reuse-receipt/1` 首次写入时同步递增 `used_count` 与 `success_count` 并刷新 `last_verified_at`；同 `entryId+turnKey` 幂等重放不重复，失败回合无回执无成功反馈，使 `memoryHealth.reuse.successRate` 与 `lastVerifiedAt` 反映真实有效复用。
- `lib/memory-maintenance.js`（`memory-maintenance/1`）对 active 记忆做确定性维护评估：矛盾主导（达到 maxContradictions 且高于 successCount）或超过 maxAgeDays 且从未复用→`expire`；未验证矛盾、矛盾压力、低置信、陈旧空闲→`review`；`superseded`/`expired` 不动作。
- 共享 PG `facet`：`harness_memory_entries` 追加 `expired_at/expire_reason`；新增 `harness_memory_maintenance_runs` 持久化每次 dry-run/apply 运行；`runMemoryMaintenance` 默认 dry-run，显式 `apply` 才把 `expire` 条目迁为 `status='expired'`（`expire_reason=maintenance:<reason>`，不删除行），过期条目自动退出 active 上下文包与跨 harness 评测。
- 可见面：HTTP `GET/POST /api/harness/memory/maintenance`、`GET /api/harness/memory/maintenance/runs`、overview `memory.maintenance`（plan/lastRun/runs）；CLI `facet spec memory maintenance [--apply]` / `maintenance-runs`；看板 `observability.html#harness-layer` 新增「记忆维护」pill/卡片/维护动作表（expire/review、原因、used/success/contradicted、age/idle）。
- 测试：`test/memory-maintenance.test.mjs`、`test/memory-maintenance-pg.test.mjs`、`facet/observability-html.test.mjs`；真实运行树烟测验证复用成功反馈、矛盾条目 dry-run→apply 过期、过期退出上下文包、HTTP/CLI/overview/看板一致。


## 14. 第六轮补强：记忆评审、固定保护与 append-only 审计（2026-12-26）

- `lib/memory-review.js`（`memory-review/1`）为 active 记忆提供显式评审决策：`keep` 刷新 `reviewed_at/reviewed_by/review_note` 且不虚增 `used_count/success_count`；`pin` 将长期规则固定（`pinned=true`）；`unpin` 解除保护；`expire` 人工过期（`status=expired`、`expire_reason=review:manual`）并保留原始条目；决策按 (entryId, decision, at, actor, note) 生成 `mrev:<sha1[:20]>` 确定性审计 ID。
- 共享 PG `facet`：`harness_memory_entries` 追加 `pinned/pinned_at/pinned_by/reviewed_at/reviewed_by/review_note`，新增 append-only `harness_memory_reviews`（含 from/to 状态、pinned 前后、actor/note）；`reviewMemoryEntry` 事务内行锁迁移 + 幂等写入；`listMemoryReviews` 可按 tenant/project/entry/decision 查询；跨租户条目不可见。
- 维护语义：pinned active 条目不进入自动维护 `expire`（老/低置信/闲置保持 keep），出现矛盾反馈进入 `review`/`pinned_contradicted` 等待人工决策；`reviewedAt` 计入最近活动且 `never_reused_stale` 同时要求 age/idle ≥ maxAgeDays，因此 keep 后从评审时间重算陈旧窗口、unpin 后恢复自动过期资格。
- 上下文包：`memoryContextPack` 按 pinned 优先排序（其余维持 confidence/updatedAt/entryId 确定性顺序），citations 暴露 `pinned` 布尔标记，使长期固定规则在注入时稳定靠前。
- 可见面：HTTP `GET/POST /api/harness/memory/reviews`、overview `memory.reviews` 与 maintenance pinned 标记；CLI `facet spec memory review|reviews`；看板 `observability.html#harness-layer` 记忆评审/固定 pill、卡片、评审表；测试 `test/memory-review.test.mjs`、`test/memory-review-pg.test.mjs`（真实 PG/HTTP/CLI/overview/维护保护）与 `facet/observability-html.test.mjs`。

## 15. 第七轮补强：记忆评审队列、批量 dry-run/apply 与批次审计（2026-12-26）

- `lib/memory-review-queue.js` 把维护计划中的待处理 `review/expire` 动作整理为只读、确定性排序的评审队列：条目带优先级、可解释的 `recommendedDecision/recommendationWhy`、复用反馈、固定标记、最近评审信息与 `mrq:<sha1[:20]>` 队列 id；推荐仅为建议，不自动改动记忆。`filterMemoryReviewQueue` 支持 priority/action/reason/limit。
- 批量评审 `memory-review-batch/1`：`normalizeMemoryReviewBatchInput` 校验非空/≤200/唯一 entryId/合法决策；`planMemoryReviewBatch` 复用单条评审策略，整批校验 active 与租户归属，任一条无效整批拒绝；`buildMemoryReviewBatchId` 生成对条目顺序不敏感的确定性 `mrb:<sha1[:20]>`。
- 共享 PG `facet`：`harness_memory_reviews` 追加 `batch_id`，新增 `harness_memory_review_batches`。`runMemoryReviewBatch` 默认 dry-run（只落批次运行记录，不改条目、不写评审）；显式 `apply` 在单事务内 `FOR UPDATE` 逐条更新条目并写入带 `batch_id` 的 append-only 评审行，任一条失败整体回滚；相同批次重放 `duplicate=true` 不重复写评审；同 batchId 跨租户返回 `MEMORY_REVIEW_BATCH_CONFLICT`（409）。
- 可见面：HTTP `GET/POST /api/harness/memory/review-queue`/`review-batches`、`GET /review-batches/:id`、`GET /reviews?batchId`、overview `memory.reviewQueue/reviewBatches`；CLI `facet spec memory review-queue|review-batch|review-batches` 与 `reviews --batch`；看板 `#harness-layer` 评审队列/评审批量 pill、卡片、队列表与批量运行表。
- 测试：`test/memory-review-queue.test.mjs`、`test/memory-review-queue-pg.test.mjs`（真实 PG/HTTP/CLI/overview）、`facet/observability-html.test.mjs`。

## 16. 第八轮补强：跨 harness 记忆传递 bundle、fail-closed 导入与 provenance（2026-12-26）

- `lib/memory-transfer.js` 把 active 记忆导出为 digest 寻址的 `memory-transfer-bundle/1`：只携带内容、证据与来源，不携带本地计数器/pin/reviewed 状态；条目按 `sourceEntryId` 排序，证据必填，空集合/重复/非法 kind/超限 fail-closed；`verifyMemoryTransferBundle` 校验 schema/digest/bundleId，任何篡改失败；`bundleId = mtb:<digest[:20]>`。
- 导入规划 `memory-transfer-plan/1`：按目标地址重算内容 hash 并给出确定性动作——同内容 active 为 duplicate、同 subject 不同内容默认 conflict(skip) 不覆盖、显式 `onConflict=supersede` 才替换旧 active、目标同内容非 active 记 skip 不复活；仅 insert/supersede 生成新条目，重置 used/success/contradicted/pinned/reviewed 并写 `source.transfer`（bundleId/bundleDigest/fromEntryId/from/importedAt）保留跨 harness 来源。
- 共享 PG `facet`：`harness_memory_transfer_runs` 持久化每次 dry-run/apply 导入运行；dry-run 只落审计不改目标条目，显式 apply 单事务内行锁目标地址、supersede 旧 active、插入新条目并记录 compact items；相同 runId 重放 `duplicate=true` 不重复写入，跨租户 `MEMORY_TRANSFER_RUN_CONFLICT`（409）；`exportMemoryTransfer` 空作用域失败关闭。
- 可见面：HTTP `GET /api/harness/memory/transfer/export`、`POST /api/harness/memory/transfer/import`（默认 dry-run）、`GET /transfer/runs` 与 `/:id`、overview `memory.transfer`；CLI `facet spec memory transfer-export|transfer-import|transfer-runs`；看板 `#harness-layer` 记忆传递 pill、卡片与运行表。
- 测试：`test/memory-transfer.test.mjs`、`test/memory-transfer-pg.test.mjs`（真实 PG/HTTP/CLI/overview/context pack）、`facet/observability-html.test.mjs`。

## 17. 第九轮补强：记忆传递冲突收件箱、显式解决与 stale fail-closed（2026-12-26）

- `lib/memory-conflict.js`（`memory-conflict/1` + `memory-conflict-resolution/1`）补上跨 harness 传递冲突的治理闭环：导入默认 skip 的主体冲突不再只停留在 run 审计 item 中，而是在显式 apply 时冻结为收件箱记录——`mcf:<sha1[:20]>` 确定性冲突 ID 覆盖租户/地址/bundle/双方条目，记录保存 sourceItem、targetSnapshot 与 targetContentHash 以及 run/bundle/source 来源；`memory-conflict-summary/1` 汇总 open/resolved/动作/harness/scope/最老 open 时长。
- 解决必须显式三选一：`keep_target` 不改目标条目；`merge_evidence` 只并集 evidenceRefs/tags 与 updatedAt 且不改 title/body/confidence/contentHash；`accept_source` 将同地址同 subject 的 active 目标全部标记 superseded，写入新 active 条目并重置 used/success/contradicted/pinned/reviewed，`source.transfer` 追加 conflictId/resolvedBy provenance；每次解决产生 `mcr:<sha1[:20]>` 审计 ID。
- 共享 PG `facet`：新增 `harness_memory_conflicts`（含解决审计列）；`runMemoryTransferImport` 在 apply 且 conflict 时同事务建行（`ON CONFLICT DO NOTHING`，重放/重复导入不重复建行）并在 compact item 回填 `conflictId`（dry-run 为 null）；`getMemoryConflict`/`listMemoryConflicts`（默认 open、支持 resolved/all/runId/scope/limit）按租户隔离；`resolveMemoryConflict` 事务内 `FOR UPDATE` 锁冲突与目标地址条目，目标缺失/非 active/contentHash 变化返回 `MEMORY_CONFLICT_TARGET_STALE`，已解决返回 `MEMORY_CONFLICT_ALREADY_RESOLVED`，并发只成功一次。
- 可见面：HTTP `GET /api/harness/memory/conflicts`、`GET /conflicts/:id`、`POST /conflicts/:id/resolve`（principal 优先 actor、跨租户 404、非法动作 400、已解决/stale 409）；overview `memory.conflicts`（summary/total/open/recent/recentOpen）；CLI `facet spec memory conflicts|conflict|conflict-resolve`；看板 `#harness-layer` 记忆冲突 pill、卡片与冲突表。
- 测试：`test/memory-conflict.test.mjs`、`test/memory-conflict-pg.test.mjs`（真实 PG/HTTP/CLI/overview）、`facet/observability-html.test.mjs`。

## 18. 第十轮补强：记忆血缘图、跨 harness 溯源与 fail-closed 异常（2026-12-27）

- 记忆条目从不原地改写，演化事实分散在 `supersedes`、`source.transfer` 与冲突解决记录；`lib/memory-lineage.js` 把它们投影为按 addressKey×subject 的确定性只读血缘图 `memory-lineage/1`：节点带 status/sourceHarness/imported/计数/resolvedConflicts，边覆盖 `supersede`（新→旧）、`transfer`（from→entry）与 `conflict_resolution`（accept_source source→result）；`origin` 追溯至本地最早节点或外部 transfer 来源（external=true、fromEntryId/fromHarness/fromAddress，不复制外部条目），并给出 `harnesses`/`crossHarness`/`hops`。
- 血缘审计 fail-closed 暴露八类异常：`supersede_reference_missing`、`supersede_cycle`、`multiple_active_nodes`、`transfer_provenance_invalid`、`transfer_run_missing`、`transfer_conflict_missing`、`transfer_conflict_unresolved`、`conflict_result_missing`；`memory-lineage-summary/1` 汇总跨 harness 链、传递条目、冲突链/resolved/open、来源 harness 分布与最大深度；`compactMemoryLineage` 供看板/overview。
- 存储只读 `getMemoryLineage`/`listMemoryLineages`（租户/项目/范围隔离，bundle 存在性核对），不新增表、不改写入；可见面 HTTP `/api/harness/memory/lineage` 与 `/entries/:id/lineage`、overview `memory.lineage`、CLI `memory lineage|lineages`、看板记忆血缘 pill/卡片/血缘表（真实默认租户观测 65 链 / 4 跨 harness / 15 传递 / 0 异常）。
- 测试：`test/memory-lineage.test.mjs`（6 项纯测试）、`test/memory-lineage-pg.test.mjs`（真实 PG/HTTP/CLI/overview）、`facet/observability-html.test.mjs`。

## 19. 记忆血缘差异（memory-lineage-diff/1）

- `lib/memory-lineage.js` 追加导出 `MEMORY_LINEAGE_DIFF_SCHEMA = "memory-lineage-diff/1"` 与 `diffMemoryLineages(before, after, { now = Date.now() } = {})`，只读比较两份血缘快照，不改动既有 `buildMemoryLineage` / `summarizeMemoryLineages` / `compactMemoryLineage` 行为。
- 输入形态：lineage 数组、`{ lineages: [...] }`、`{ chains: [...] }` 与单个 `{ lineage: {...} }` 等价归一；空数组合法；非对象/非列表、元素缺少非空 `lineageId` 或同一输入内 `lineageId` 重复时一律 fail-closed 抛 `MemoryLineageError`（`code = MEMORY_LINEAGE_DIFF_INVALID`），不静默丢弃。
- 每个 lineage 归一为稳定快照：`lineageId/addressKey/subject/headEntryId/headStatus/headHarness/crossHarness/harnesses(排序)/hops/origin(kind,entryId,harness,external)/stats(nodes,active,superseded,expired,transferredEntries,conflictResolutions,openConflicts,anomalies)/chain entryIds/anomalies`。`createdAt/updatedAt/generatedAt/asOf` 等时间/展示噪声字段不参与比较。
- 异常身份键固定为 `code|entryId|reference|conflictId|bundleId|sorted entryIds`，快照保留 `code/entryId/reference/conflictId/bundleId/entryIds/message` 等身份字段；排序与集合去重不依赖输入顺序，打乱 lineage/anomaly 顺序输出逐字段一致。
- 输出 `{ schema, asOf, before:{chains,anomalies,crossHarnessChains}, after:{...}, summary:{added,removed,changed,unchanged,anomaliesOpened,anomaliesResolved,headChanges,crossHarnessChanges,byAnomalyOpened,byAnomalyResolved}, added:[快照], removed:[快照], changed:[{lineageId,addressKey,subject,changedFields,headChanged,fromHeadEntryId,toHeadEntryId,crossHarnessChanged,entriesAdded,entriesRemoved,anomaliesOpened,anomaliesResolved,before,after}], unchanged:[lineageId...], anomalies:{opened:[扁平行],resolved:[扁平行]} }`。
- `changedFields` 取值集合为 `head | crossHarness | origin | entries | anomalies | stats`；`added/removed/changed/unchanged` 按 `lineageId` 升序；`anomalies.opened/resolved` 为扁平异常行（含 `lineageId/addressKey/subject/code/entryId...`，按 `code/addressKey/entryId` 等稳定键升序），新增/移除整条链时其异常也计入全局打开/收敛。
- CLI：`facet spec memory lineage-diff --before <file> --after <file>`（离线纯函数对比，不连接 PG；缺任一参数退出码 2 并返回 `USAGE`），stdout 输出 `{ ok: true, schema: "harness-layer-cli/1", diff }`。实现位于 `facet/cli/spec-commands.mjs` 的 `cmdMemory` 顶部，先于任何 `withStore`。
- 测试入口：纯函数 `test/memory-lineage-diff.test.mjs`，黑盒 CLI `test/memory-lineage-diff-cli.test.mjs`（spawn `facet/cli/facet.js`，环境变量移除 `FACET_NARRATIVE_DATABASE_URL`/`TIDE_ALLOW_PG_IN_TESTS` 证明无数据库依赖）。

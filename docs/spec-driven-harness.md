# 规范驱动的 Harness 契约层（Spec-Driven Harness）

> schema：`harness-contract/1`（故事契约 + change `harness-contract.yaml`）· `harness-contract-audit/1` · `capability-ledger/1` · `capability-candidate/1`
> 代码：`lib/harness-contract.js`、`lib/capability-ledger.js`、`lib/capability-precipitation.js`（纯规则）、`lib/memory-precipitation.js`（纯规则）、`lib/memory-maintenance.js`（纯规则）、`lib/harness-layer-store.js`（共享 PG）、`scripts/lib/harness-contract-repo.js`（磁盘装配）、`scripts/tide-audit-contract.mjs`、`scripts/check-product-blueprint.mjs`、`scripts/tide-archive-sweep.mjs`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/web/public/observability.html`
> OpenSpec：`openspec/changes/facet-spec-harness-contract/`（归档后合并进 `openspec/specs/spec-driven-harness/spec.md`）

## 1. 为什么是 Harness 契约而不是概率生成器

传统 Loop + verify 只回答「跑完测试没有」，没有回答三个会让迭代退化成概率生成器的问题：

1. **开工前基础设施在哪**：领域需要哪些能力、由谁提供、是否 ready、复用哪个真实产物；不能每次从零生成。
2. **旧设施怎么处置**：`check-product-blueprint.mjs`、`tide-archive-sweep.mjs`、能力目录等旧入口必须显式列出 touched 点、适配器与 characterization 证据，不能悄悄绕过。
3. **约束是否可验证**：故事先声明边界与不变量，change 开工前逐项解析，合入/归档前有门禁；未声明的旧故事保持兼容，不追溯判红。

因此这一层把「故事契约」写进产品蓝图，把「change 解析」写成 `harness-contract.yaml`，把「能力资产」写入可复用账本，并接入既有蓝图 gate、归档 gate、CLI/HTTP/看板。

## 2. 故事契约（`product-blueprints/*.yaml`）

产品蓝图故事可选声明 `harness_contract`（仅声明了才启用本门禁）：

```yaml
- id: us-collab-spec-harness-contract
  harness_contract:
    required_capabilities:
      - cap.harness-contract-evaluator
      - cap.spec-gate-integration
    boundaries:
      - 不绕过 OpenSpec 蓝图与既有 acceptance/story 门禁另建一套规范系统
    legacy_touchpoints:
      - id: legacy-check-product-blueprint
        path: scripts/check-product-blueprint.mjs
        risk: 既有 changes 校验入口同时承载故事声明、acceptance 覆盖与关系校验
    invariants:
      - id: inv-contract-gate-truth
        text: 声明 harness_contract 的故事必须由 change 的 harness-contract.yaml 解析全部能力、遗留触点、边界与不变量，缺失即红
    non_goals:
      - 不自动绕过 Tide 合并门或替代人工拍板
```

- 解析：`normalizeStoryContract(story.harness_contract)`；未声明 `harness_contract` 的故事不启用门禁。
- 当前蓝图 v18 在 `long-term-collaboration.yaml` 声明 22 条故事（其中 10 条带 `harness_contract`）；运行时能力/沙箱/会话续接/第二轮强制执行闭环/能力自主沉淀/记忆自主沉淀/记忆反馈与维护分别由 `us-collab-capability-runtime`、`us-collab-acp-session-continuity`、`us-collab-runtime-enforcement-closure`、`us-collab-capability-precipitation`、`us-collab-memory-precipitation`、`us-collab-memory-maintenance` 等故事与对应 change 契约承载。能力账本种子 32 个 ready 能力，第三轮 4 个能力候选能力、第四轮 4 个记忆沉淀能力与第五轮 4 个记忆维护/成功反馈能力已 seed 到共享 PG `facet` 能力账本并写入复用事件。

## 3. Change 契约（`openspec/changes/<change>/harness-contract.yaml`）

```yaml
schema: harness-contract/1
stories: [us-collab-spec-harness-contract, us-collab-capability-ledger]
capabilities:
  - id: cap.harness-contract-evaluator
    mode: reuse           # reuse | new
    ref: lib/harness-contract.js
  - id: cap.new-thing
    mode: new
    ref: lib/new-thing.js
    tests: [test/new-thing.test.mjs]
legacy:
  - id: legacy-check-product-blueprint
    path: scripts/check-product-blueprint.mjs
    adapter: readChangeContractFile + evaluateHarnessContract 接入既有 changes 校验
    characterization: test/harness-contract-gate.test.mjs
boundaries_acknowledged: true
invariants:
  - id: inv-contract-gate-truth
    text: 声明 harness_contract 的故事必须由 change 的 harness-contract.yaml 解析全部能力、遗留触点、边界与不变量，缺失即红
    verified_by: test/harness-contract.test.mjs
non_goals_acknowledged: true
```

### 错误码

| 错误码 | 含义 |
| --- | --- |
| `HARNESS_CONTRACT_MISSING` | 故事声明了 `harness_contract`，open change 缺 `harness-contract.yaml` |
| `CAPABILITY_NOT_DECLARED` | 故事要求的能力未在 change 契约中解析 |
| `CAPABILITY_REUSE_REF_MISSING` | `reuse` 能力缺少 `ref`（真实产物/账本条目） |
| `CAPABILITY_NOT_READY` | `reuse` 能力在 PG 能力账本里不存在或状态不是 `ready` |
| `NEW_CAPABILITY_UNVERIFIED` | `new` 能力缺少 `ref` 或 `tests` 证据 |
| `LEGACY_ADAPTER_MISSING` / `LEGACY_CHARACTERIZATION_MISSING` | 遗留触点缺适配说明或 characterization 测试证据 |
| `BOUNDARIES_NOT_ACKNOWLEDGED` | 未设置 `boundaries_acknowledged: true` |
| `INVARIANT_NOT_VERIFIED` | 不变量缺少 `verified_by` 证据 |
| `HARNESS_CONTRACT_YAML_INVALID` | YAML/schema 解析失败 |

门禁语义：open change 有问题 → error（`check-product-blueprint.mjs changes --strict` 非零退出）；归档历史仅 warning/`archivedDebt`；无 `harness_contract` 的旧故事不新增错误。

## 4. 能力账本（`capability-ledger/1`）

- 纯规则 `lib/capability-ledger.js`：
  - 状态 `draft|ready|deprecated`；种类 `tool|script|skill|component|adapter|service|standard`；
  - `ready` 强制同时具备 `contract`、`tests`、`sourceRefs`；
  - 复用事件强制 `capabilityId`、`changeId`、`outcome`（`reused|blocked|failed|replaced`）、`evidenceRef`，非 ready 能力拒绝复用；
  - `rankReuseCandidates`：reuse-first 确定性排序（仅 ready，优先匹配 query/tags/kind 与复用次数高者）；
  - `buildCapabilityAudit`：ready/draft/deprecated、按 kind/status 分布、reuseEvents、reusedCapabilities、reuseRate、逐能力复用计数。
- 存储 `lib/harness-layer-store.js`（共享 5432 PG，无 SQLite 回退）：`harness_capabilities`、`harness_capability_reuse_events`。
- 读面：`GET/POST /api/harness/capabilities`、`GET/POST /api/harness/capabilities/reuse`；`facet spec capability list|register|reuse|audit`。

## 5. 门禁、审计与归档

- 契约审计 CLI：
  ```sh
  node scripts/tide-audit-contract.mjs --blueprint long-term-collaboration --json
  node scripts/tide-audit-contract.mjs --ledger --json          # 用共享 PG 能力账本校验 reuse ready
  node scripts/tide-audit-contract.mjs --ledger --strict --json # openFailures>0 或 --ledger 不可用时退出码 1
  ```
  输出 `harness-contract-audit/1`：顶层 `ok`（open 失败与账本可用性）、`summary`（contractStories、requiredCapabilitiesDistinct、legacyTouchpoints、invariants、changesWithContract、openChanges、openGateFailures、archivedDebt）、`ledger{checked,available,note}`、`storyContracts`、`openFailures`、`byBlueprint`。
- 能力账本种子（幂等）：`node scripts/seed-harness-capabilities.mjs --tenant default [--json]`。注册 32 个平台 ready 能力（含沙箱/账本绑定/运行审计/降级恢复、`cap.capability-candidate-*` 4 项、`cap.memory-precipitation-*` 4 项与 `cap.memory-maintenance-*` / `cap.memory-reuse-success-feedback` 4 项）并写入真实复用事件；共享 PG `facet` 库中该账本保留平台能力行，测试能力按 test tenant 隔离。
- `scripts/check-product-blueprint.mjs changes`：在既有 acceptance gate 后接入 `evaluateHarnessContract`，审查每个 open change 的 `harness-contract.yaml`。
- `scripts/tide-archive-sweep.mjs`：`archiveDecisionFor({cardStatuses, strictOk, acceptanceOk, contractOk, contractReason})` 在 `contractOk=false` 时返回 `ready:false`、`reason` 含 `harness contract unresolved`；`main()` 用 `evaluateChangeHarnessContractGate` 读取实际契约。

## 6. API / CLI / 看板

- `facet spec contract [--ledger|--static] [--blueprint <id>] [--strict]`：契约审计 + 看板摘要 + 账本状态。
- `facet spec capability ...`：与 HTTP 同源的账本读写；候选队列子命令 `candidates|candidate|propose|promote|reject`。
- `GET /api/harness/overview` 与 `GET /api/harness/contract`：看板与外部只读入口。
- `observability.html#harness-layer`：展示契约故事数/open 契约失败、ready 能力/复用率、能力候选（待评审/已晋升/复用建议）、记忆候选（pending/total、复用回执、复用率与候选行）、记忆维护（expire/review 计划、动作原因、年龄/空闲与运行记录）、记忆卫生/回执覆盖、跨 harness 同源一致、结构化智能体交互；读不到时显式报错，不伪造 0。
- 真实运行入口：`node facet/cli/facet.js spec ...` 与 broker `GET /api/harness/overview`（需认证，未认证 401、跨租户 403）。

## 7. 测试与实测

- 单元：`test/harness-contract.test.mjs`、`test/capability-ledger.test.mjs`
- 磁盘/门禁：`test/harness-contract-gate.test.mjs`、`scripts/test-archive-sweep-gate.mjs`
- PG/HTTP/CLI：`test/harness-layer-store-pg.test.mjs`、`test/harness-routes-pg.test.mjs`、`test/harness-spec-cli.test.mjs`、`test/memory-maintenance.test.mjs`、`test/memory-maintenance-pg.test.mjs`
- 看板静态：`facet/observability-html.test.mjs`

**2026-12-26 本轮实测**：
- `node --test test/harness-contract.test.mjs test/harness-contract-gate.test.mjs test/capability-ledger.test.mjs test/harness-memory-contract.test.mjs test/perspective-ledger.test.mjs test/harness-layer-store-pg.test.mjs test/harness-work-session-memory.test.mjs test/harness-routes-pg.test.mjs test/harness-spec-cli.test.mjs facet/observability-html.test.mjs scripts/test-archive-sweep-gate.mjs` → **48 pass / 0 fail**（并发与串行均通过）；`facet/cli/work-session.test.mjs` 11 pass，`test/facet-work-session-executor.test.mjs` 19 pass。
- `node scripts/tide-audit-contract.mjs --blueprint long-term-collaboration --ledger --strict` → `ok=true`，`contractStories=4`、`requiredCapabilitiesDistinct=11`、`legacyTouchpoints=6`、`invariants=11`、`changesWithContract=2`、`openGateFailures=0`、`archivedDebt=0`（归档前 openChanges=2；两个 change 已 `openspec archive` 归档后 openChanges=0），`PG ledger ready=11`，退出码 0。
- `node scripts/seed-harness-capabilities.mjs --tenant default --json` → `ready=11`、`total=11`、`reuseEvents=11`、`reuseRate=1`。
- 运行树 `paas-tide-local-wt` 已同步并重启 broker（3155）；真实 `GET /api/harness/overview` 返回：`contractStories=4`、`openFailures=0`、`capabilities ready=11/11 reuseRate=1`、`memory hygiene=1 / active=2 / receiptCoverage=1`、`cross-harness consistent=true`、`interactions total=2 open=1`；`observability.html#harness-layer` 由 Playwright 真实渲染无 JS 错误，截图见交付 `harness-layer-board.png`（契约故事 4 / open 契约失败 0 / ready 能力 11 / 能力复用 100% / 记忆卫生 100% / 写回回执覆盖 100% / 跨 harness 一致 / 待处理交互 1）。

## 8. 能力自主沉淀（`capability-candidate/1`）

- 纯核心 `lib/capability-precipitation.js`：候选身份由 tenant+project+kind+归一化 name 确定性生成 `cand:<16hex>`；kind 限能力账本种类、name 非空、至少一条 evidenceRef；提议时按同租户账本做 reuse-first 判重（精确/高相似 ready → `reuse` + `ledgerMatches`，同名 draft/deprecated → `merge`，其余 → `adopt`）；重复观测幂等合并证据且不改变已 promoted/rejected 决策；晋升委托 `normalizeCapability` 强制 contract/tests/sourceRefs。
- 运行时自动沉淀：`facet/cli/work-session.mjs` 成功回合自动从 runtime assembly 的 unbound atom 与 result `capabilityProposals`/`capabilityCandidates` 产生 proposed 候选，证据含 `runtime-turn:<turnKey>` 与 `runtime-assembly:<assemblyId>`，摘要写入 `runtimeAudit.capabilityCandidates`、execution metadata 与 checkpoint state；失败不阻断成功回合，失败/幂等重放回合不重复沉淀。
- 共享 PG `facet`：`harness_capability_candidates` 表 + store `proposeCapabilityCandidate/get/list/promoteCapabilityCandidate/rejectCapabilityCandidate/capabilityCandidateAudit`；显式 promote 原子写 ledger ready + 候选 promoted（`alreadyPromoted` 幂等），被拒/已晋升不可误改；tenant/project 隔离。
- 可见面：HTTP `GET/POST /api/harness/capability-candidates`、`GET /:id`、`POST /:id/promote|reject`、overview `capabilityCandidates`；CLI `facet spec capability candidates|candidate|propose|promote|reject`；看板 `observability.html#harness-layer` 能力候选 pill/卡片/表格。
- 测试：`test/capability-precipitation.test.mjs`（纯规则 6 项）、`test/capability-precipitation-pg.test.mjs`（真实 PG store、HTTP/CLI/overview、runtime lifecycle 自动沉淀 3 项）；扩展 `facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。

## 9. 运行时记忆自主沉淀（`memory-precipitation/1`）

- 纯核心 `lib/memory-precipitation.js`：`memory-precipitation/1` 从 turn result 的 `memoryProposals`/`memoryCandidates` 提取规范化候选并补齐 `runtime-turn:<turnKey>`/`runtime-assembly:<assemblyId>` 证据与 source（非法项隔离进 errors）；`memory-candidate-plan/1` 在同租户/同地址按 reuse-first 输出 `adopt|reuse|merge|supersede|rejected`（active 相同 contentHash→reuse、已拒绝→rejected 不复活、pending→merge、同 subject 不同内容→supersede 仅显式 accept 生效）；`memory-reuse-receipt/1` 以 `mue:<sha1(entryId,turnKey)[:24]>` 确定性生成注入记忆复用事件；`memory-precipitation-audit/1` 汇总 pending/accepted/rejected、推荐/种类分布、证据覆盖、入口复用率与回执计数。
- PG 持久化：`harness_memory_candidates` 扩展 `recommendation/matches/updated_at`，新增 `harness_memory_usage_events`；`proposeMemoryCandidate` 只落 pending（复用 active 条目累证据、pending/rejected 合并证据不复活），`recordMemoryUsage` 按 event_id 幂等且仅首次插入递增 `used_count`（跨租户/不存在/非 active 跳过），`listMemoryUsageEvents`、`memoryPrecipitationAudit`、`listMemoryCandidates` 支持 projectId/kind/recommendation 过滤；`writeMemoryCandidate` 修正 pending 重复写入 `duplicate` 标记。
- 运行时 hook：`facet/cli/work-session.mjs` 成功回合自动从 result 提议 pending 记忆候选并对注入 memory context pack citations 记录复用回执；摘要写入 `runtimeAudit.memoryCandidates/memoryReuse`、execution metadata 与 checkpoint state（`memoryCandidateIds/memoryReusedEntryIds`）；失败/幂等重放回合不沉淀不计数，失败不阻断成功回合。
- 可见面：HTTP `GET /api/harness/memory/candidates` 过滤参数、overview `memory.candidates`（total/pending/accepted/rejected/byRecommendation/recent/audit）；CLI `facet spec memory candidates|audit|usage`；看板 `observability.html#harness-layer` 新增记忆候选 pill/卡片/表格。
- 测试：`test/memory-precipitation.test.mjs`（纯规则 5 项）、`test/memory-precipitation-pg.test.mjs`（真实 PG store、HTTP/CLI/overview、runtime lifecycle 自动沉淀+复用回执 3 项）；扩展 `facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。

## 10. 记忆效果反馈与维护闭环（`memory-maintenance/1`）

- 纯策略 `lib/memory-maintenance.js`：`normalizeMaintenancePolicy`（默认 `staleDays=30`、`maxAgeDays=90`、`maxContradictions=2`、`minConfidence=0.35`，支持别名/边界）；`evaluateMemoryMaintenance` 对 active 记忆输出确定性 `expire/review/keep`：矛盾主导（`contradicted >= maxContradictions && contradicted > success`）或超过 `maxAgeDays` 且从未复用→`expire`；未验证矛盾/矛盾压力/低置信/陈旧空闲→`review`；`superseded`/`expired` 不产生动作；`buildMemoryMaintenanceRunId` 生成 `mmr:<sha1[:20]>`。
- PG 持久化：`harness_memory_entries` 追加 `expired_at`/`expire_reason`；新增 `harness_memory_maintenance_runs`；`planMemoryMaintenance` 只读计划，`runMemoryMaintenance` 默认 dry-run、显式 `apply` 仅将 `expire` 条目迁为 `status=expired`（写 `maintenance:<reason>`，不删除行）并持久化每次 dry-run/apply 运行；`listMemoryMaintenanceRuns` 按 tenant/project/scope 查询；过期条目退出 active 上下文包与 health active 统计。
- 成功反馈：`recordMemoryUsage` 首次写入 `entryId+turnKey` 幂等回执时同步 `used_count+1`、`success_count+1` 并刷新 `last_verified_at`；同回合/幂等重放不重复计数，失败回合不产生回执或成功反馈。
- 可见面：HTTP `GET/POST /api/harness/memory/maintenance`、`GET /api/harness/memory/maintenance/runs`、overview `memory.maintenance`（plan/lastRun/runs）；CLI `facet spec memory maintenance [--apply]` / `maintenance-runs`；看板 `#harness-layer` 记忆维护 pill/卡片/维护动作表。
- 测试：`test/memory-maintenance.test.mjs`（纯策略 4 项）、`test/memory-maintenance-pg.test.mjs`（真实 PG store、dry-run/apply、过期退出上下文包、HTTP/CLI/overview 2 项）；扩展 `facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。

## 11. 记忆评审与固定生命周期（`memory-review/1`）

- 纯核心 `lib/memory-review.js`：`normalizeMemoryReviewInput` 校验 `entryId` 与 `keep|pin|unpin|expire` 决策；`planMemoryReview` 仅允许 active 条目并输出确定性迁移（`keep` 刷新 `reviewed_at/reviewed_by/review_note` 不虚增 used/success；`pin` 置 `pinned=true/pinned_at/pinned_by`；`unpin` 清除固定字段；`expire` 迁移 `status=expired`、`expire_reason=review:manual` 并清除固定）；`buildMemoryReviewId` 生成确定性 `mrev:<sha1[:20]>` 审计 ID；非 active/缺失/跨租户分别显式报错。
- PG 持久化：`harness_memory_entries` 追加 `pinned/pinned_at/pinned_by/reviewed_at/reviewed_by/review_note`；新增 append-only `harness_memory_reviews`（含 from/to 状态、pinned 前后、actor/note）；`reviewMemoryEntry` 在事务内 `FOR UPDATE` 迁移并 `ON CONFLICT DO NOTHING` 幂等（`duplicate=true`），不删除或改写正文；`listMemoryReviews` 支持 tenant/project/entry/decision 过滤。
- 维护与上下文包：pinned active 条目不被自动维护过期（老/低置信/闲置仍 keep），矛盾反馈升级为 `review`/`pinned_contradicted`；`reviewedAt` 计入活动且 `never_reused_stale` 需同时满足 age 与 idle ≥ maxAgeDays（keep 后重算陈旧窗口，unpin 后恢复可过期）；`memoryContextPack` 将 pinned 条目优先排序并暴露 `citation.pinned`。
- 可见面：`GET/POST /api/harness/memory/reviews`（匿名 401、非法决策 400、跨租户 404）、overview `memory.reviews`（schema/pinned/total/recent/lastReview）、CLI `facet spec memory review|reviews`、看板 `#harness-layer` 记忆评审/固定 pill、卡片与评审表、维护表 pinned 标记。
- 测试：`test/memory-review.test.mjs`、`test/memory-review-pg.test.mjs`（真实 PG + HTTP + CLI + overview + 维护保护生命周期）、`facet/observability-html.test.mjs`、契约门禁/CLI 计数测试。

## 12. 记忆评审队列与批量治理（`memory-review-queue/1` + `memory-review-batch/1`）

- 纯核心 `lib/memory-review-queue.js`：`buildMemoryReviewQueue` 将维护计划中的 `review/expire` 动作整理成只读评审队列（`review` 之外忽略 `keep`），按高→普通→低优先级、`expire` 先于 `review`、矛盾数降序、空闲天数降序、`entryId` 升序排序，并附最近评审（`lastReviewDecision/Actor/At`）与 `summary` 分布；`recommendMemoryReviewDecision` 给出确定性 `expire/keep` 建议、优先级与 `recommendationWhy`（只是建议，绝不自动执行）；`queueId = mrq:<sha1[:20]>`；`filterMemoryReviewQueue` 支持 priority/action/reason/limit。
- 批量规划 `memory-review-batch/1`：`normalizeMemoryReviewBatchInput` 要求 items 非空、≤200、`entryId` 唯一、决策合法（缺省继承批次 note，重复报 `MEMORY_REVIEW_BATCH_DUPLICATE_ENTRY`）；`buildMemoryReviewBatchId` 生成对 items 顺序不敏感的 `mrb:<sha1[:20]>`；`planMemoryReviewBatch` 复用 `planMemoryReview` 对整批做 active/租户校验并输出逐条 patch/reviewId，任一条缺失/跨租户/非 active 整批拒绝（fail-closed）。
- PG 持久化：`harness_memory_reviews` 追加 `batch_id` 与索引；新增 `harness_memory_review_batches`（batch_id PK、tenant/project、apply、actor/note、summary/items/review_ids、created_at）；`runMemoryReviewBatch` 默认 dry-run 只落批次运行记录；显式 `apply` 在单事务内 `FOR UPDATE` 逐条更新条目并插入带 `batch_id` 的 append-only 评审行，任一条失败整体回滚；同 batchId 重放 `duplicate=true` 不重复写评审，跨租户冲突返回 `MEMORY_REVIEW_BATCH_CONFLICT`（HTTP 409）。`getMemoryReviewBatch`/`listMemoryReviewBatches` 与 `listMemoryReviews({batchId})` 支持过滤。
- 可见面：HTTP `GET /api/harness/memory/review-queue`、`GET/POST /api/harness/memory/review-batches`、`GET /api/harness/memory/review-batches/:id`、`GET /api/harness/memory/reviews?batchId`；overview `memory.reviewQueue`/`memory.reviewBatches`；CLI `facet spec memory review-queue|review-batch|review-batches` 与 `memory reviews --batch`；看板 `observability.html#harness-layer` 评审队列/评审批量 pill、卡片、队列表与批量运行表。
- 测试：`test/memory-review-queue.test.mjs`（4 项纯测试）、`test/memory-review-queue-pg.test.mjs`（真实 PG 存储 + HTTP + CLI + overview 2 项）；扩展 `facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`；蓝图 v20 第二十四条故事 `us-collab-memory-review-queue`。

## 13. 跨 harness 记忆传递（`memory-transfer-bundle/1` + `memory-transfer-plan/1`）

- 纯核心 `lib/memory-transfer.js`：`buildMemoryTransferBundle` 只导出 active 记忆的内容/证据/来源（不含 used/success/contradicted/pinned/reviewed 本地状态），按 `sourceEntryId` 排序、证据必填、重复/非法 kind/空集合/超限 fail-closed；digest 覆盖 `{source,generatedAt,note,items}`，`bundleId = mtb:<sha1[:20]>`；`verifyMemoryTransferBundle` 校验 schema/条目上限/证据/source/digest/bundleId 任一失败关闭。`planMemoryTransferImport` 按目标地址重算内容 hash，给出 `insert/supersede/duplicate/conflict/skip`：同内容 active 幂等 duplicate、同 subject 不同内容默认 conflict（skip）不覆盖、仅显式 `onConflict=supersede` 替换旧 active、目标同内容非 active 记 skip 不复活；新条目重置本地状态并写 `source.transfer` provenance。`buildMemoryTransferImportId` 生成 `mti:<sha1[:20]>`，对 bundle/目标/策略/模式/actor/note/时间敏感。
- 共享 PG `facet`：新增 `harness_memory_transfer_runs`（run_id PK、bundle_id/digest、source/policy/apply/actor/note/summary/items、tenant/project/scope、created_at）；`exportMemoryTransfer` 只读 active 导出 bundle；`runMemoryTransferImport` 在事务内校验 bundle 后检查 runId——同租户重放 `duplicate=true`，跨租户 `MEMORY_TRANSFER_RUN_CONFLICT`（409）；dry-run 只落审计不改条目，显式 apply 事务内对目标地址行锁、supersede 旧 active 并插入新条目；`getMemoryTransferRun`/`listMemoryTransferRuns` 支持 tenant/project/scope/apply 过滤。
- 可见面：HTTP `GET /api/harness/memory/transfer/export`、`POST /api/harness/memory/transfer/import`、`GET /api/harness/memory/transfer/runs`、`GET .../runs/:id`（匿名 401、篡改 bundle 400、跨租户 404/冲突 409）；overview `memory.transfer`（schema/total/recent/lastRun）；CLI `facet spec memory transfer-export|transfer-import|transfer-runs`；看板 `observability.html#harness-layer` 记忆传递 pill、卡片与运行表（批次/bundle、来源→目标、模式/策略、结果分布、操作者/备注、时间）。
- 测试：`test/memory-transfer.test.mjs`（4 项纯测试）、`test/memory-transfer-pg.test.mjs`（真实 PG 存储 + HTTP + CLI + overview + context pack 2 项）；扩展 `facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`；蓝图 v21 第二十五条故事 `us-collab-memory-transfer`。

## 14. 记忆传递冲突收件箱与显式解决（`memory-conflict/1` + `memory-conflict-resolution/1`）

- 纯核心 `lib/memory-conflict.js`：`buildMemoryConflictRecord` 把导入时默认 skip 的主体冲突冻结为持久化快照（`sourceItem`、`targetSnapshot`、`targetContentHash`、run/bundle/source 来源），`buildMemoryConflictId` 生成对租户/地址/bundle/双方条目敏感的 `mcf:<sha1[:20]>`；校验 target active/地址/双方 subject 与证据/kind，非法 fail-closed。`summarizeMemoryConflicts` 输出 `memory-conflict-summary/1`（total/open/resolved/byResolution/bySourceHarness/byTargetScope/oldestOpenAt/oldestOpenAgeMs）。
- 显式解决 `planMemoryConflictResolution`（`memory-conflict-resolution/1`）：只允许 open 冲突，目标必须仍存在、同地址、active 且 contentHash 与快照一致（否则 `MEMORY_CONFLICT_TARGET_STALE`；已解决 `MEMORY_CONFLICT_ALREADY_RESOLVED`）。`keep_target` 不改条目；`merge_evidence` 只并集 evidenceRefs/tags 与 updatedAt，不改 title/body/confidence/contentHash；`accept_source` 将同地址同 subject 的 active 条目全部 supersede，新建 active 条目重置 used/success/contradicted/pinned/reviewed 并写 `source.transfer`（含 conflictId/resolvedBy provenance）；规划产出确定性 `mcr:<sha1[:20]>` 审计 ID。
- 共享 PG `facet`：新增 `harness_memory_conflicts`（冲突快照 + 解决审计列）与索引；`runMemoryTransferImport` 在显式 `apply` 且 item.action=conflict 时同事务建冲突行（`ON CONFLICT (conflict_id) DO NOTHING` 保证重放/重复导入不重复建行）并在 compact item 回填 `conflictId`（dry-run 为 null）；`getMemoryConflict`/`listMemoryConflicts`（默认 open、支持 resolved/all/runId/scope/limit）按租户隔离；`resolveMemoryConflict` 事务内 `FOR UPDATE` 锁冲突行与目标地址条目、按规划写回条目与 `status='open'` 条件更新落解决审计，并发只成功一次。
- 可见面：HTTP `GET /api/harness/memory/conflicts`、`GET /api/harness/memory/conflicts/:id`、`POST /api/harness/memory/conflicts/:id/resolve`（非法动作/状态 400、未知或跨租户 404、已解决/target stale 409，principal 优先 actor）；overview `memory.conflicts`（schema/summary/total/open/recent/recentOpen）；CLI `facet spec memory conflicts|conflict|conflict-resolve`；看板 `observability.html#harness-layer` 记忆冲突 pill、卡片与冲突表（双方摘要、证据/标签差异、解决方式、时间）。
- 测试：`test/memory-conflict.test.mjs`（8 项纯测试）、`test/memory-conflict-pg.test.mjs`（真实 PG/HTTP/CLI/overview 2 项）；扩展 `facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`；蓝图 v22 第二十六条故事 `us-collab-memory-conflict-resolution`。

## 15. 记忆血缘与跨 harness 溯源审计（`memory-lineage/1` + `memory-lineage-summary/1`）

- 纯核心 `lib/memory-lineage.js`：按 tenant+addressKey+subject 构建只读血缘图——节点含 status/kind/sourceHarness/imported/transfer/supersedes/计数/resolvedConflicts；边含 `supersede`（新→旧）、`transfer`（from→entry，外部来源标 external）、`conflict_resolution`（accept_source source→result）；Kahn 拓扑确定性旧→新排序，active 最新为 `headEntryId`，`origin` 为最早本地节点或外部 transfer 来源（external=true，不复制外部条目）；`harnesses/crossHarness/hops/conflicts/stats` 汇总。
- 八类 fail-closed 异常：`supersede_reference_missing`、`supersede_cycle`、`multiple_active_nodes`、`transfer_provenance_invalid`、`transfer_run_missing`、`transfer_conflict_missing`、`transfer_conflict_unresolved`、`conflict_result_missing`，只显式报告不修复。`summarizeMemoryLineages` 输出 `memory-lineage-summary/1`（chains/entries/active/superseded/expired/transferredEntries/crossHarnessChains/conflictChains/resolvedConflicts/openConflicts/byOriginHarness/byAnomalyCode/anomalies/maxHops 等）；`compactMemoryLineage` 供列表/看板。
- 共享 PG 只读投影 `lib/harness-layer-store.js`：`getMemoryLineage(entryId,{tenantId})` 加载同地址全部状态条目、同地址冲突与租户 transfer bundle 存在性后构建完整 lineage（跨租户/不存在 null）；`listMemoryLineages({tenantId,projectId,scope,limit})` 分组、汇总、异常优先排序返回 `memory-lineage-list/1`；不新增表、不改写入事务。
- 可见面：HTTP `GET /api/harness/memory/lineage`、`GET /api/harness/memory/entries/:id/lineage`（跨租户/不存在 404 `MEMORY_LINEAGE_ENTRY_NOT_FOUND`，匿名 401）；overview `memory.lineage`（available=false 显式降级不伪造 0）；CLI `facet spec memory lineage --id` / `memory lineages`；看板 `observability.html#harness-layer` 记忆血缘 pill、卡片与血缘表（主题/地址/origin→当前 harness/条目链/深度状态/传递冲突/异常）。
- 测试：`test/memory-lineage.test.mjs`（6 项纯测试）、`test/memory-lineage-pg.test.mjs`（真实 PG/HTTP/CLI/overview 1 项）；扩展 `facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`；蓝图 v23 第二十七条故事 `us-collab-memory-lineage`。

## 相关

- 统一 capability 与运行时沙箱装配、可恢复 ACP 会话：`docs/capability-runtime.md`（`runtime-assembly/1`、`facet spec runtime`、`harness_runtime_assemblies`）。

## 16. AI 执行计划（`execution-plan/1`）

- 纯核心 `lib/execution-plan.js`：校验并归一化 AI 产出的执行计划——目标/判据、岗位（kind/pack/agent/harness/capabilities/permissions/budget）、带 `approach/files/acceptance` 的卡片、依赖 needs、自动聚类（共享文件或依赖相连并查集）、同波文件重叠禁止（`PARALLEL_FILE_OVERLAP`）、`single_session` 单卡约束、`merge.auto` 收口全部实现卡；岗位权限复用 `lib/rbac-decision.js` 动作表并做最小权限硬上限（reviewer/verifier 仅 read/call，只有 steward 可 delete，禁 `*`）；`planSchedule/derivePlanState/summarizeExecutionPlan` 输出波次、合并波次、nextAction 与摘要。
- AI 规划器 `lib/execution-plan-planner.js`：紧凑 prompt 约束 schema/硬规则/最少会话/可执行 acceptance；`extractPlannerJson` 容错 fenced/解释文本/字符串括号；`planExecutionWithAI` 对校验错误带 `previousErrors` 有界重试，runner 失败报 `PLANNER_RUNNER_FAILED`。
- 本地计划库 `lib/execution-plan-store.js`：`FACET_EXECUTION_PLANS_DIR` 或 `~/.facet/execution-plans/<planId>.json`（`execution-plan-record/1`），原子写 0600，保留 applied；坏文件列表跳过、show 报错。
- Tide 物化 `server/execution-plan-tide.js`：`materializeExecutionPlan` 建 wave + `bl-<planId>--<cardId>` 卡片，映射 `tide-*` 角色并把 AI 岗位/能力/权限/依赖/思路/验收写入 `card.source.tide` 与 prompt；`merge.auto` 额外建 `bl-<planId>--merge`（`kind=review`、`tide-steward`、needs=after、合并白名单并集）；重复 taskId 预检查 `TASK_DUPLICATE`。
- 可见面：`facet plan propose|list|show|validate|apply|status`；`GET /api/execution-plans`、`GET /api/execution-plans/:planId`（`execution-plan-api/1`，匿名 401/未知 404/非法 400）。
- 测试与实测：`test/execution-plan.test.mjs`、`test/execution-plan-planner.test.mjs`、`test/execution-plan-tide.test.mjs`、`test/execution-plan-routes.test.mjs`、`test/execution-plan-cli.test.mjs` → 21 pass / 0 fail；真实 `facet plan propose --harness doubao` 生成 `smoke-plan-plan`（single_session，1 implement + auto merge），`plan show/apply/status` 对临时 sqlite 台账跑通。详见 `docs/ai-work-plan.md`。

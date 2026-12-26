---
stories: [us-collab-capability-precipitation]
---

# Change: facet-capability-precipitation

## Why
能力账本已经能登记带契约/测试/源码证据的 ready 能力并记录复用事件，运行时装配也会把选定 atom 绑定到账本；但“AI 自主沉淀能力”仍只有手动 register：真实 iteration 中未绑定账本的 atom 或智能体在回合里发现的可复用能力不会自动进入候选队列，也没有复用优先判重、重复观测证据合并、显式晋升与拒绝审计。缺少这条闭环，软件生长仍依赖每轮重新生成，而不是把公共能力持续沉淀下来复用。

## What Changes
- 能力候选纯核心：新增 `lib/capability-precipitation.js`（`capability-candidate/1`）：确定性候选身份（tenant+project+kind+归一化 name，ID `cand:<16hex>`）；kind/name/evidence 校验；按同租户 ready/draft 账本做 reuse-first 判重（`reuse` + ledgerMatches / 同名非 ready `merge` / 其余 `adopt`）；重复观测幂等合并 evidenceRefs/sourceRefs/tests/tags 且不改变 promoted/rejected 决策；晋升委托 `normalizeCapability` 强制 contract/tests/sourceRefs；审计 `capability-candidate-audit/1`；从 runtime assembly unbound atom 与 result.capabilityProposals 提取候选。
- PG 候选队列与显式晋升：`lib/harness-layer-store.js` 新增 `harness_capability_candidates` 表与 `proposeCapabilityCandidate/get/list/promote/reject/capabilityCandidateAudit`；promote 校验通过后原子写 ledger ready 能力并更新候选 promoted（保留 candidateId/evidenceRefs metadata），重复 promote 幂等 `alreadyPromoted=true`；rejected/promoted 不可误改；tenant/project 隔离。
- 运行时自动沉淀：`facet/cli/work-session.mjs` 的 `attachRuntimeLifecycle` 在成功回合并完成幂等/检查点后，自动把 runtime assembly unbound atoms 与 result.capabilityProposals 提议为候选（证据含 `runtime-turn:<turnKey>` 与 `runtime-assembly:<assemblyId>`），失败不阻断成功回合；摘要写入 `runtimeAudit.capabilityCandidates`、execution metadata 与 checkpoint state；失败/幂等重放回合不重复沉淀。
- 可见面：`facet/harness-routes.js` 新增 `GET/POST /api/harness/capability-candidates`、`GET /:id`、`POST /:id/promote`、`POST /:id/reject` 与 overview.capabilityCandidates；`facet/cli/spec-commands.mjs` 新增 `facet spec capability candidates|candidate|propose|promote|reject`；`facet/web/public/observability.html#harness-layer` 新增能力候选 pill/卡片/表格。
- 能力种子与测试：`scripts/seed-harness-capabilities.mjs` 新增 4 个 ready 能力；新增 `test/capability-precipitation.test.mjs`、`test/capability-precipitation-pg.test.mjs`（真实 PG + HTTP + CLI + runtime lifecycle），扩展 `facet/observability-html.test.mjs` 与契约计数测试。
- 蓝图 v16 新增第二十条故事 `us-collab-capability-precipitation`，承载自动沉淀、复用优先判重、显式晋升/拒绝与可见面验收。

## Stories
- `us-collab-capability-precipitation` — 能力候选自主沉淀、复用优先判重与显式晋升闭环（蓝图第二十条故事，挂载本 change）

## Impacts
- 代码：`lib/capability-precipitation.js`（新增）、`lib/harness-layer-store.js`、`facet/cli/work-session.mjs`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/web/public/observability.html`、`scripts/seed-harness-capabilities.mjs`。
- 测试：`test/capability-precipitation.test.mjs`（新增）、`test/capability-precipitation-pg.test.mjs`（新增）、`facet/observability-html.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/harness-spec-cli.test.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v16、`docs/spec-driven-harness.md`、`docs/capability-runtime.md`、本 change `harness-contract.yaml`/`acceptance.yaml`/`specs/` 与 `openspec/specs/harness-capability-precipitation/spec.md`。

---
stories: [us-collab-spec-harness-contract, us-collab-capability-ledger]
---

# Change: facet-spec-harness-contract

## Why
传统 Loop+verify 的问题不是缺少循环，而是每次迭代都从概率生成重新开始：规范没有提前声明该领域需要的基础设施与旧设施处置，AI 沉淀出的公共能力没有可复用账本，迭代规范容易退化成概率生成器。用户明确要求把 BDD/规范驱动开发做成 Multi-Harness 的 Harness 约束系统：故事先声明 required_capabilities/boundaries/legacy_touchpoints/invariants，change 开工前用 harness-contract.yaml 解析复用或新建能力、适配旧设施并验证不变量；同时由能力账本记录可复用能力与真实复用事件，让公共能力被持续沉淀和复用。

## What Changes
- 新增 `lib/harness-contract.js`（`harness-contract/1`）：解析故事 `harness_contract` 与 change `harness-contract.yaml`，校验 reuse 能力需 ready 账本/ref、new 能力需 ref+tests、遗留触点需 adapter+characterization、边界确认与不变量 verified_by；未声明 harness_contract 的旧故事不启用门禁。
- 新增 `scripts/lib/harness-contract-repo.js`、`scripts/tide-audit-contract.mjs`；接入 `scripts/check-product-blueprint.mjs changes` 门禁。open change 缺契约/未解析即红；归档历史仅 warning/archivedDebt。
- 新增 `lib/capability-ledger.js`（`capability-ledger/1`）：能力契约/所有者/版本/标签/源码/测试证据与状态；ready 晋升强制 contract+tests+sourceRefs；复用事件强制 capabilityId/changeId/outcome/evidenceRef；确定性 reuse-first 排序；能力审计。
- 新增 `lib/harness-layer-store.js` 的 capability 表与复用事件表；`/api/harness/capabilities`、`/api/harness/capabilities/reuse` 与 `facet spec capability` CLI。
- 蓝图 `long-term-collaboration.yaml` version 13 新增两条故事并声明 `harness_contract`；本 change 的 `harness-contract.yaml` 完整解析能力/旧设施/边界/不变量。
- 文档：`docs/spec-driven-harness.md`；不引入 SQLite，不改变既有 acceptance/story 门禁语义。

## Stories
- `us-collab-spec-harness-contract` — 规范驱动 Harness 契约层
- `us-collab-capability-ledger` — 能力账本：沉淀、验证与 reuse-first

## Impacts
- 代码：`lib/harness-contract.js`、`lib/capability-ledger.js`、`lib/harness-layer-store.js`、`scripts/lib/harness-contract-repo.js`、`scripts/tide-audit-contract.mjs`、`scripts/check-product-blueprint.mjs`、`facet/harness-routes.js`、`facet/cli/spec-commands.mjs`、`facet/index.js`、`facet/cli/facet.js`。
- 测试：`test/harness-contract.test.mjs`、`test/harness-contract-gate.test.mjs`、`test/capability-ledger.test.mjs`、`test/harness-layer-store-pg.test.mjs`、`test/harness-routes-pg.test.mjs`、`test/harness-spec-cli.test.mjs`。
- 文档/规范：`product-blueprints/long-term-collaboration.yaml` v13、`docs/spec-driven-harness.md`、本 change `harness-contract.yaml`/`acceptance.yaml`/`specs/`。
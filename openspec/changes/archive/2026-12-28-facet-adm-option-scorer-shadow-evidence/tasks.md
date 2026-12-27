# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/ability-decision-model.yaml` 为 `us-adm-option-scorer-shadow` 登记 `links.changes: [facet-adm-option-scorer-shadow-evidence]` 并追加蓝图 history v3（不改故事正文与 draft 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/ability-decision-model/spec.md`，以可复跑命令声明覆盖 `ac-adm-shadow` / `ac-adm-constraint`
- [x] 1.3 新增 `scripts/test-adm-option-scorer-shadow.mjs`：两条场景判据走真实 `facet work declare --goal/--role` / `facet capability resolve` CLI、真实 sqlite work store 与真实 sidecar 子进程（stdin/stdout、超时、非法输出、5 类约束违反 proposal）

## 2. 影子模式与约束门实现

- [x] 2.1 新增 `packages/facet-kernel/src/adm-proposal.js`：`validateAdmProposal` 形状检查、`checkAdmProposalConstraints`（required / 依赖闭包 / 权限 / 预算 / 可选上限）、`buildSnapshotFromAdmProposal`（enforce 合法 proposal 的可验证快照）
- [x] 2.2 新增 `lib/adm-sidecar.js`：同步有界超时 sidecar 客户端（`FACET_ADM_SIDECAR_URL` HTTP / `FACET_ADM_SIDECAR_CMD` stdin-stdout，`FACET_ADM_TIMEOUT_MS`），异常映射 fallback.reason 且永不抛出
- [x] 2.3 `lib/capability-assembly-service.js`：`resolveAssembly` / `resolveProfileAssembly` 非 off 模式调用 `evaluateAdmOptionScorer`；shadow 生效快照与 off 逐字节相同并携带 `adm`（`decisionMode="rule"`、`admProposal`、`fallback`）；enforce 约束违反拒绝回退并记 `fallback.reason="constraint_violation"`；`adm-decision/1` 记录 `decision.mode`（`rule`/`model`）
- [x] 2.4 5 个 resolve 调用点（work declare --goal / --profile、capability resolve / profile resolve、mobile work、goal loop）透传装配 `adm` 到 `recordRuleDecisionForTask`
- [x] 2.5 `packages/facet-kernel/src/adm-proposal.test.js` / `test/adm-shadow.test.mjs`：内核约束门单测 + command / loopback HTTP sidecar 集成测试

## 3. 验证

- [x] 3.1 复跑 `node scripts/test-adm-option-scorer-shadow.mjs --all`（2 条场景均 `pass`）
- [x] 3.2 复跑 `node --test test/adm-shadow.test.mjs test/adm-decision-record.test.mjs test/adm-dataset.test.mjs packages/facet-kernel/src/adm-proposal.test.js packages/facet-kernel/src/adm-decision.test.js`
- [x] 3.3 通过 `node scripts/check-story-acceptance-decl.mjs facet-adm-option-scorer-shadow-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-decision-model.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate facet-adm-option-scorer-shadow-evidence --strict`

## Workflow follow-up

- 归档时由 `openspec archive facet-adm-option-scorer-shadow-evidence --yes` 将 change 移入 `openspec/changes/archive/2026-12-28-facet-adm-option-scorer-shadow-evidence/`，并把 `specs/ability-decision-model/spec.md` 的 2 条 requirement 合并进既有 `openspec/specs/ability-decision-model/spec.md`（原 Purpose 保留，+2 requirements）；`status: draft` 与蓝图 history 保持不变。
---
lane: fix
stories:
  - us-adm-option-scorer-shadow
---

# Change: facet-adm-option-scorer-shadow-evidence

## Why

`ability-decision-model` 蓝图的 `us-adm-option-scorer-shadow`（选项打分 ADM 以影子模式接入，
规则内核仍是默认与兜底）已由基线 `72b832cc0a` 的 Phase 0 落地：`resolveAssembly` /
`resolveProfileAssembly` 统一 5 个 resolve 调用点，`recordRuleDecisionForTask` 已能在
`FACET_ADM=shadow` 下写 `adm-decision/1`。但基线缺少真正接入 sidecar 的 proposal 打分链路
（记录中一律 `fallback.reason=scorer_unavailable`），也没有 `links.changes` 与载体 change，
两条 Given/When/Then 场景没有可复跑的判据。

本 change 补齐影子模式与约束门的最小实现、2 条参数化场景判据与证据载体：不改规则内核默认
行为，`FACET_ADM=off` 时返回形状与 v0 逐字节等价；不改故事正文与 `status: draft`（不把故事标成
verified）。

## Stories

- `us-adm-option-scorer-shadow` — 选项打分 ADM 以影子模式接入，规则内核仍是默认与兜底（r-owner）。

## What Changes

1. `packages/facet-kernel/src/adm-proposal.js`（纯内核，零 IO）：
   - `validateAdmProposal`：校验 sidecar 响应 `adm-proposal/1`（schema、非空唯一 `selectedIds`、
     `confidence`/`scores`/`adapterId` 形状）；
   - `checkAdmProposalConstraints`：按与规则内核一致的硬约束逐项检查 required（显式 + role +
     依赖闭包）⊆ selected、每个已选原子的依赖闭包 ⊆ selected、已选原子权限均被授予、总 cost
     ≤ budget、非 required 选项数 ≤ maxOptional，任一违反即拒绝 proposal；
   - `buildSnapshotFromAdmProposal`：仅 enforce 接受合法 proposal 时构造可验证的
     capability-set/1 快照（`verifyCapabilitySetSnapshot` 通过）。
2. `lib/adm-sidecar.js`：同步、有界超时的 ADM sidecar 客户端（`FACET_ADM_SIDECAR_URL` HTTP 或
   `FACET_ADM_SIDECAR_CMD` stdin/stdout 子进程；`FACET_ADM_TIMEOUT_MS` 默认 2000ms），异常映射到
   `scorer_unavailable` / `timeout` / `invalid_proposal` / `error`，永不抛出阻断装配。
3. `lib/capability-assembly-service.js`：
   - `resolveAssembly` / `resolveProfileAssembly` 在非 off 模式调用 `evaluateAdmOptionScorer`；
     shadow（及未命中的 canary）下生效快照仍是规则快照（与 off 逐字节相同），返回 `adm`
     元数据（`decisionMode="rule"`、`admProposal` 非空、`fallback=null`）；任何超时/非法/违反
     约束记 `fallback.reason` 并返回规则快照；
   - `FACET_ADM=enforce` 下 proposal 违反 required / 依赖闭包 / 权限 / 预算 / 可选上限任一 →
     拒绝并回退规则快照，记 `fallback.reason="constraint_violation"`，不返回越界快照；合法
     proposal 才应用并记 `decisionMode="model"`；
   - `adm-decision/1` 的 `decision.mode` 区分生效来源（`rule` 默认/兜底，`model` enforce 接受）；
     `recordRuleDecisionForTask` 消费装配结果 `adm`，5 个 resolve 调用点（work declare --goal、
     work declare --profile、capability resolve/profile resolve、mobile work、goal loop）全部透传。
4. `scripts/test-adm-option-scorer-shadow.mjs`：2 条参数化场景判据，真实 CLI 子进程 + 真实
   sqlite work book + 真实 sidecar 子进程（stdin/stdout、超时、非法输出、违反约束 proposal）：
   - `ac-adm-shadow`：FACET_ADM=shadow + 合法 proposal → `work declare` 与 `capability resolve`
     生效快照与 FACET_ADM=off 逐字节相同；decision 记录 `decision.mode="rule"` 且 `admProposal`
     非空、`fallback=null`；timeout / invalid / constraint_violation 各自记 `fallback.reason`
     且返回规则快照、declare 正常成功；
   - `ac-adm-constraint`：FACET_ADM=enforce + 5 类违反（required / dependency_missing /
     permission_denied / budget_exceeded / max_optional_exceeded）逐一拒绝、回退规则快照并记
     `fallback.reason="constraint_violation"`，越界原子不出现在生效快照中。
5. `packages/facet-kernel/src/adm-proposal.test.js` / `test/adm-shadow.test.mjs`：内核约束门与
   真实 loopback HTTP sidecar / command sidecar 的单元与集成测试。
6. `openspec/changes/facet-adm-option-scorer-shadow-evidence/acceptance.yaml`：2 条 dotted 场景声明。
7. 蓝图 `product-blueprints/ability-decision-model.yaml` 为 `us-adm-option-scorer-shadow` 双侧登记
   `links.changes`，版本 2→3 追加 history；`status: draft` 保持不变。

## 判据口径

- 影子模式必须走真实 `facet work declare --goal --role` 与 `facet capability resolve` 子进程，
  对照 FACET_ADM=off 的同一输入快照做 `JSON.stringify` 逐字节比较，不以手工构造对象代替。
- sidecar 必须是真实子进程（stdin 请求 JSON → stdout proposal JSON）或真实 loopback HTTP；
  超时用例必须实际超时被杀且不阻断 declare（exit 0）。
- 约束违反逐类独立用例，断言记录 `fallback.reason="constraint_violation"`、记录
  `fallback.violations` 含对应 code、生效快照与规则快照一致且 violating atom 未进入 selected。

## 非目标

- 不改规则内核 `resolveCapabilitySet` / `scoreCapabilityAtom` 的默认打分与选择逻辑；
- 不做适配器注册表 / 训练 / 灰度（属后续故事）；
- 不改 `product-blueprints/ability-decision-model.yaml` 的故事正文与 `status: draft`；
- 不改历史归档 change。

## Impact

- 内核：`packages/facet-kernel/src/adm-proposal.js`、`adm-decision.js`、`capability-assembly.js`（导出 helper）。
- 宿主：`lib/adm-sidecar.js`、`lib/capability-assembly-service.js`、`facet/cli/work-commands.mjs`、
  `facet/cli/capability-commands.mjs`、`facet/mobile-work-routes.js`、`lib/goal-loop-work-adapter.js`。
- 测试与文档：`scripts/test-adm-option-scorer-shadow.mjs`、`test/adm-shadow.test.mjs`、
  `packages/facet-kernel/src/adm-proposal.test.js`、`openspec/changes/facet-adm-option-scorer-shadow-evidence/*`、
  `product-blueprints/ability-decision-model.yaml`（仅 links + history）。
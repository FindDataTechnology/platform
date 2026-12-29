---
lane: fix
stories:
  - us-capset-resolve
---

# Change: facet-capset-resolve-evidence

## Stories

- `us-capset-resolve` — 按目标装配最小充分能力集。

## Why

`us-capset-resolve`（按目标装配最小充分能力集）的实现已随 fix 车道 v0 落地（`4b0da68060`：内核 `packages/facet-kernel/src/capability-assembly.js` 的 `resolveCapabilitySet` / `verifyCapabilitySetSnapshot`、宿主 `lib/capability-catalog.js`、用户面 `facet/cli/capability-commands.mjs` 的 `facet capability resolve`），但蓝图故事 `links.changes` 为空，没有活跃/归档 carrier change，goal-loop 的实时缺口扫描仍把它列为 `storyGap`（改前 `storyGaps=1`，仅剩 `us-capset-resolve`）。

本 change 只补「故事证据载体」，不改实现、不手改故事 `status`（保持 `ready`，`verified` 由 Tide 证据链判定）：

- 新增 `scripts/test-facet-capset-resolve.mjs`：按 `--story us-capset-resolve --scenario <id>` 参数化执行 4 条验收场景，全部走真实 `facet capability resolve --json` CLI 子进程（隔离 `FACET_*` 环境并指向不存在的 `FACET_CORE_ENV_FILE`，确保默认读取检出 `packs/`），不 mock。
- 新增 `acceptance.yaml`，为 `ac-capset-resolve-mixed`、`ac-capset-resolve-digest`、`ac-capset-resolve-permission`、`ac-capset-resolve-budget` 各绑定一条可复跑命令。
- 在 `specs/capability-assembly/spec.md` 锁定按目标装配快照、摘要确定可复现、权限 fail-closed 与授权放行、必选超预算结构化失败的长期规格。
- 在 `product-blueprints/facet-capability-assembly.yaml` 为 `us-capset-resolve` 登记 `links.changes: [facet-capset-resolve-evidence]` 并追加 history v12（version 11→12）。

## 仓库演进与数字对账

故事原文 `ac-capset-resolve-mixed` 的 Given/Then 数字（`tide-explore cost=1926`、`tide-goal cost=1588`、`tide-flow cost=3611`、`usedTokens=7125`、`deferred 31`）写于 2026-12-25 v0 基线 `4b0da68060`（16 个 pack、`tide-guide` v1.14.0 12 条声明，总原子 35）。当前基线 `a20f6dae2d` 已演进为 23 个 pack / 60 原子（`tide-guide` v1.50.0 14 条声明），成本估算随 `SKILL.md` 增长而漂移：当前检出 `--goal … --role proposer` 实际为 `tide-explore 1926 / tide-goal 1732 / tide-flow 4157`、`usedTokens=7815`、`deferred=56`、`excluded=1`。

探针如实分别验证，不用旧数字冒充当前状态：

1. 当前检出 `packs/`（默认路径、不传 `--packs-dir`）：断言 `packsDir` 解析到仓库 `packs/`、`skipped=[]`；`selected` 按序为 `tide-guide:tide-explore(role,0)` / `tide-guide:tide-goal(role,0)` / `tide-guide:tide-flow(match,3)`，每条成本等于 `estimateSkillCostTokens` 从 `SKILL.md` 独立重算值；`budget.maxTokens=8000`、`usedTokens=selected 之和`、`remainingTokens=maxTokens-usedTokens`、`usedTokens ≤ 8000`；`deferred` 非空且全为 `no_match`；`excluded` 含 `tide-guide:rbac-onboarding(reason=permission,missing=["rbac.onboarding"])`；`selected+deferred+excluded` 恰好划分 `catalogFromPacksDir(packs).atoms` 且 `registry.atomCount` 等于桶总数；`verifyCapabilitySetSnapshot` 通过。
2. v0 基线快照（`git archive 4b0da68060 packs`）：对同一 CLI 传入该快照目录，锁定故事原文数字——`selected` 为 `tide-explore(role,1926,0)` / `tide-goal(role,1588,0)` / `tide-flow(match,3611,3)`，`budget={maxTokens:8000,usedTokens:7125,remainingTokens:875}`，`deferred=31` 条全 `no_match`，`excluded` 含 `tide-guide:rbac-onboarding(reason=permission)`，三桶划分该快照 35 个原子且快照校验通过。

## 判据口径

- `ac-capset-resolve-digest`：同参真实 CLI 重复 resolve 两次，断言快照逐字节一致、`digest` 匹配 `^sha256:[0-9a-f]{64}$`；对 `selected[0]` 的 `id/pack/kind/ref/summary/cost/why/score` 与 `selected[2].cost` 逐字段克隆篡改，每次 `verifyCapabilitySetSnapshot` 返回 `ok=false` 且错误含 `digest does not match` / `digest mismatch`。
- `ac-capset-resolve-permission`：先读真实 `packs/tide-guide/manifest.json` 断言 `rbac-onboarding` 确实声明 `permissions=["rbac.onboarding"]`；未授权 resolve 时该原子在 `excluded(reason=permission,missing=["rbac.onboarding"])`；加 `--allow-permission rbac.onboarding` 后离开 `excluded`/`deferred` 并以 `why="match"` 进入 `selected`。
- `ac-capset-resolve-budget`：`--require` 三个 tide-guide 原子、`--max-tokens 1000`，断言真实进程退出码 1、stdout 为空（无截断快照）、stderr 结构化 JSON `CAPABILITY_BUDGET_EXCEEDED` 且 `details.usedTokens` 等于三个 `SKILL.md` 估算成本之和、`details.maxTokens=1000`、`details.required` 列出全部必选 id，错误载荷不含 `capabilitySet`。

## 非目标

- 不改 `packages/facet-kernel/src/capability-assembly.js` / `facet/cli/capability-commands.mjs` / `lib/capability-catalog.js` 的既有实现；
- 不改 `product-blueprints/facet-capability-assembly.yaml` 的故事正文与 ready 状态（只补 `links.changes` 与 history）；
- 不改历史归档 change。

## 证据

- 探针：`scripts/test-facet-capset-resolve.mjs`（`--all` 或逐场景 `--story us-capset-resolve --scenario <id>`）
- 声明：`openspec/changes/facet-capset-resolve-evidence/acceptance.yaml`
- 规格：`openspec/changes/facet-capset-resolve-evidence/specs/capability-assembly/spec.md`
- 蓝图登记：`product-blueprints/facet-capability-assembly.yaml`（`us-capset-resolve.links.changes` + history v12）
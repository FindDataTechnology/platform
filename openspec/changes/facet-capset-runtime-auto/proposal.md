---
stories: [us-capset-runtime-auto]
lane: deep
---

# Proposal: facet-capset-runtime-auto — 能力集装配接进执行面：按目标自动装配 + 能力权限走 RBAC 统一裁决

## Stories

- us-capset-runtime-auto

## Why（用户 2026-12-25 定调 + v0 现状取证）

用户定调：「细分领域一个方向有不少方案，现在用 skills 和 MCP 的隔离来构造不同智能体团队，
不是最好的方式；应该按用户目标从现有资源库构造合适的能力集（保持上下文对目标的专注），
搭配自迭代方案。这应该是 facet 的机制。」v0 最小机制已走 fix 车道落地 `4b0da68060`
（`docs/fix-log.md` 2026-12-25）：

- 内核 `packages/facet-kernel/src/capability-assembly.js`：capability-set/1 声明校验、原子派生、
  打分、`resolveCapabilitySet`、digest、快照校验；`lib/capability-catalog.js` 从 pack 目录造目录；
  `packs/tide-guide/manifest.json` 声明 12 条能力（v1.14.0）。
- 用户面只有手动 CLI：`facet capability catalog|resolve`；work 卡只有人**手写** `capabilitySet`
  才会带快照进 evidence/ledger（`packages/facet-kernel/src/work.js:959`、`:1278`）。
- 权限只有静态 `--allow-permission` 列表（`facet/cli/capability-commands.mjs`），未接
  `lib/rbac-decision.js` 统一裁决点——同一问题两套答案，违背「单一裁决点」。

所以 v0 是「内核 + 手动工具」，还不是机制：执行面（`work declare`）不会自动装配；能力声明的
`permissions` 没有走 agent RBAC 的 allow/deny 裁决与留痕（verdict/reason/policyId）。

## What Changes

1. **RBAC 权限桥 `lib/capability-permissions.js`（新，纯函数）**
   - `rbacPermissionDecisions({ principal, policies, permissions })`：对一组能力权限名（形如
     `rbac.onboarding`）逐个调用 `lib/rbac-decision.js` 的 `evaluate({ principal, action: "call",
     resource: "capability:" + permission, policies, defaultEffect: "deny" })`；把 `verdict ===
     "allow"` 的权限收进 `granted[]`，每个权限一条决策记录 `{ permission, verdict, reason,
     policyId }`（取自 `decisionRecord`）。
   - 纪律沿用 rbac-decision：无 DB、无 env、无缓存；策略由调用方每次传入（撤销下一次调用即生效）；
     只有 allow 才授予，deny/无策略一律不授予（fail-closed）。
2. **`facet capability resolve` 增 `--principal <kind:id>` 与 `--rbac-policies <file>`**
   - 二者同时给出时用 RBAC 裁决得出 granted 权限集（与 `--allow-permission` 并集）；
     输出 JSON 增加 `permissionDecisions[]`（不改 `capabilitySet` 快照 schema 与 digest 算法）。
   - 缺 `--principal` 或策略文件不可读 → 结构化错误（`USAGE`/`INVALID_POLICY`），不静默当无权限。
3. **`facet work declare` 自动装配**
   - 新增 flags：`--goal <text>`、`--role <r>`、`--require <id,id>`、`--max-tokens <n>`、
     `--max-optional <n>`、`--allow-permission <a,b>`、`--principal <kind:id>`、
     `--rbac-policies <file>`、`--packs-dir <dir>`。
   - 卡未带 `capabilitySet` 且给了 `--goal` → 用 packs 目录建 catalog → resolve（按 flags）→
     把快照挂到 `card.capabilitySet` 再 `engine.declare`；输出 JSON 带快照 digest。
   - 卡已带 `capabilitySet` 又给 `--goal` → 报错（USAGE），不静默覆盖；两者都无 → 保持现行为逐字节不变。
   - resolve 失败（`CAPABILITY_BUDGET_EXCEEDED`/`PERMISSION_DENIED`/`INVALID_CATALOG` 等）→
     结构化错误落 stderr、退出非零、不声明任务（不静默降级、不丢必选能力）。
   - 同输入重复 declare 幂等（同 digest）。
4. **测试**：`lib/capability-permissions.test.mjs`（allow/deny/无策略/撤策略即时生效/默认拒绝）、
   `facet/cli/capability-commands.test.mjs`（`--principal/--rbac-policies` 正反例）、
   `test/capability-runtime-auto.test.mjs`（`work declare --goal` 端到端：自动装配挂快照 → show →
   tick 结算 evidence/ledger 带 ref；冲突/超预算/空目录错误路径）。

## Out of scope

- 不接会话启动、团队模板与岗位能力需求档案（蓝图故事 `us-capset-team-profile`，另立 change）。
- 不改 `capability-set/1` 快照 schema / digest 算法、不动内核 `resolveCapabilitySet` 签名。
- 不做能力归因指标与反向迭代建议（蓝图故事 `us-capset-verify-loop`，另立 change）。
- 不新增 RBAC 策略存储/表（策略由调用方传入或读文件）；不改 `lib/rbac-decision.js` 既有语义。

## 判据（负例自证）

- 正例：`facet work declare --card card.json --goal "来了一个新需求，想对齐目标判断该走 deep 还是
  demo，然后走全流程" --role proposer --packs-dir packs` → 声明成功且 `card.capabilitySet.selected`
  为 tide-explore/tide-goal/tide-flow，digest 与同参 `facet capability resolve` 输出一致。
- 负例：① 卡已带快照再给 `--goal` → 非零退出且不覆盖卡上的快照；② 策略 deny / 无策略时
  `rbac.onboarding` 能力不进 selected（excluded reason=permission）且 `permissionDecisions` 记 deny；
  ③ `--require` 必选总成本超 `--max-tokens` → `CAPABILITY_BUDGET_EXCEEDED`，不落任务；
  ④ 空目录 → `INVALID_CATALOG`。

## 验证

- 单测：`node --test lib/capability-permissions.test.mjs facet/cli/capability-commands.test.mjs test/capability-runtime-auto.test.mjs test/facet-work-capability-set.test.mjs`
- 契约：`openspec validate facet-capset-runtime-auto --strict`
- 真实面：仓库 packs 上 `facet work declare --goal … --role proposer`（临时 root）→ `facet work show` 读回 digest；`facet capability resolve --principal … --rbac-policies …` 输出 permissionDecisions。
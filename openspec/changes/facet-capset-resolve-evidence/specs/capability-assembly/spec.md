# capability-assembly Specification

## ADDED Requirements

### Requirement: `facet capability resolve` 按目标/岗位/预算装配最小充分能力集快照

`facet capability resolve --goal <text> --role <r> --json` MUST 输出 `capability-set/1` 快照：`selected` 逐条含 `id/pack/kind/ref/summary/cost/why/score`（岗位 `why=role`、触发词命中 `why=match`）；未命中原子进 `deferred(reason=no_match)`；权限未授予的原子进 `excluded(reason=permission)` 并列 `missing`；三桶 MUST 恰好划分目录原子；`budget.usedTokens` MUST 等于 selected 成本之和且 `≤ maxTokens`（缺省 8000），`registry.atomCount` 与桶总数一致。v0 基线快照（`4b0da68060`，`tide-guide` v1.14.0）上该命令 MUST 复现故事原文数字（见场景）。

#### Scenario: 混合目标按岗位与触发词装配出最小充分快照且目录原子全量账平

- **GIVEN** 仓库 `packs/` 目录，目标「来了一个新需求，想对齐目标判断该走 deep 还是 demo，然后走全流程」，岗位 `proposer`，预算缺省 8000；v0 基线为 `tide-guide` v1.14.0 的 12 条声明
- **WHEN** 执行 `facet capability resolve --goal … --role proposer --json`
- **THEN** `capabilitySet.selected` 含 `tide-explore(why=role)`、`tide-goal(why=role)`、`tide-flow(why=match,score=3)` 且成本与 `SKILL.md` 字节估算一致；`budget.usedTokens = selected 成本之和 ≤ 8000`；`deferred` 全为 `no_match`；`excluded` 含 `tide-guide:rbac-onboarding(reason=permission)`；三桶恰好划分目录原子；v0 基线快照锁定故事原文数字 `1926 / 1588 / 3611`、`usedTokens=7125`、`deferred=31`

### Requirement: 同输入 resolve 的摘要确定可复现，篡改 selected 条目即校验失败

相同输入（目标、岗位、权限、预算、目录）重复执行 `facet capability resolve --json` MUST 产出逐字节相同的快照与相同的 `sha256:` digest，且 `verifyCapabilitySetSnapshot(snapshot)` 返回 `{ok:true,errors:[]}`。对快照任一 `selected` 条目的字段（`id/pack/kind/ref/summary/cost/why/score` 等）做任意修改后，`verifyCapabilitySetSnapshot` MUST 返回 `ok=false` 且错误信息指出 `digest does not match`（digest mismatch）。

#### Scenario: 重复 resolve digest 相同，篡改 selected 后 verifyCapabilitySetSnapshot 报 digest mismatch

- **GIVEN** 同一次 resolve 的输入（目标、岗位、权限、预算、目录）
- **WHEN** 重复 resolve 或对快照任意改一个 selected 条目后再校验
- **THEN** 重复 resolve 的 digest 完全相同且快照逐字节一致；被改过的快照 `verifyCapabilitySetSnapshot` 返回 `ok=false` 并指出 digest mismatch

### Requirement: 声明权限的能力未授予即 excluded，显式授权后进入候选并可被选中

能力声明 `permissions`（如 `tide-guide:rbac-onboarding` 声明 `["rbac.onboarding"]`）时，resolve 未授予该权限 MUST 把该能力放进 `excluded`（`reason="permission"`，`missing` 列出缺失权限），不得丢弃或静默选入；显式传 `--allow-permission rbac.onboarding` 后该能力 MUST 离开 `excluded` 进入候选，并在目标命中时以 `why="match"` 进入 `selected`。

#### Scenario: 未授权时能力在 excluded(reason=permission)，加 --allow-permission 后进入候选并可被 selected

- **GIVEN** 仓库 `packs/tide-guide` 的 `rbac-onboarding` 能力声明 `permissions=["rbac.onboarding"]`，resolve 未授予该权限
- **WHEN** 加 `--allow-permission rbac.onboarding` 重新 resolve
- **THEN** 未授权时该能力在 `excluded`（`reason=permission`，`missing=["rbac.onboarding"]`）；授权后不在 `excluded`/`deferred`，进入候选并被 `selected`（`why=match`），快照校验通过

### Requirement: 必选能力成本超预算时结构化失败且不静默截断

`--require` 指定的必选能力声明成本合计超过 `--max-tokens` 时，`facet capability resolve` MUST 以非零退出码失败、must NOT 在 stdout 输出任何截断快照，并在 stderr 返回结构化 JSON：`{ok:false,error:{code:"CAPABILITY_BUDGET_EXCEEDED",details:{usedTokens,maxTokens,required[]}}}`，`usedTokens` MUST 等于必选能力成本之和、`maxTokens` 为传入预算、`required` 列出全部必选能力 id。

#### Scenario: --require 合计成本超 --max-tokens 时退出非零并返回 CAPABILITY_BUDGET_EXCEEDED

- **GIVEN** 必选能力（`--require tide-guide:tide-explore --require tide-guide:tide-goal --require tide-guide:tide-flow`）声明成本合计超过 `--max-tokens 1000`
- **WHEN** 执行 resolve
- **THEN** 退出非零并返回 `CAPABILITY_BUDGET_EXCEEDED`（`details` 含 `usedTokens` 与 `maxTokens` 及 `required[]`），stdout 没有任何截断快照，不静默截断必选能力
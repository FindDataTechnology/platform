---
stories: [us-capset-team-profile]
lane: deep
---

# Proposal: facet-capset-profile-runtime — 岗位档案接进执行面：work declare --profile 直接装配 + role.optional 兑现

## Stories

- us-capset-team-profile

## Why（补齐 us-capset-team-profile 的剩余一半）

`facet-capset-team-profile` 交付了 `capability-profile/1` 内核与 `facet capability profile list|resolve`，
但对照故事原文「实例化或分派新任务时由 Facet 解析成能力集注入该岗位上下文」，还有两处没闭环：

1. **档案的 `role.optional` 被校验却从未生效**：`validateCapabilityProfile` 接受 `optional: string[]`，
   但 `resolveCapabilityProfile` 只把 `role.required` 传给 `resolveCapabilitySet`，`optional` 被静默忽略——
   岗位写了可选偏好等于没写。
2. **执行面没有按档案装配的入口**：`facet work declare` 只有 `--goal` 一次性 flags；要按岗位档案声明任务，
   只能手工跑 `profile resolve` 再把快照塞进卡 JSON。团队/岗位档案还不是「声明工作卡」的一等入口。

## What Changes

1. **内核 `capability-assembly.js` 支持显式可选偏好 `optional[]`**
   - `resolveCapabilitySet({..., optional})`：`optional` 里的原子 id 必须存在于目录（未知 → `UNKNOWN_CAPABILITY`，
     fail-closed）；它们是**非必选**偏好——即使目标词面不命中也可成为候选（`why:"optional"`），
     排序优先于普通命中（先按 explicit 标记，再按 score/utility/cost/id）；
   - 非必选纪律不变：缺权限 → `excluded(reason:"permission")`；超预算 → `deferred(reason:"budget")`；
     超 `maxOptional` → `deferred(reason:"max_optional")`，绝不抛 `CAPABILITY_BUDGET_EXCEEDED`；
     与 `required` 重复时必选优先（`why` 为 required/role/dependency）。
   - 默认 `optional=[]` 时快照字节等价（digest 不变）。
2. **`capability-profile.js` 透传 `role.optional`**：`resolveCapabilityProfile` 把 `role.optional ?? []` 传入
   `resolveCapabilitySet`，岗位可选偏好真正进入快照与上下文清单 `context[]`。
3. **CLI 重构 + 执行面入口**（`facet/cli/capability-commands.mjs`、`facet/cli/work-commands.mjs`）
   - 抽出并导出 `loadProfileRef(profileRef, deps)`（支持档案文件路径或 `capability-profiles/` 目录下的裸 id，
     缺失 `PROFILE_NOT_FOUND`）、`profileGrantsFromFlags({flags, profile, onlyRole})`（声明权限只申请，
     显式 `--allow-permission`/`--allow-all-permissions` ∪ RBAC allow 裁决，fail-closed 不缓存）、
     `resolvePacksDir(flags, deps)`；`facet capability profile resolve` 与新入口共用同一套解析/裁决逻辑。
   - `facet work declare --profile <file|id> [--role <id>] [--profiles-dir <dir>] [permission/packs flags]`：
     解析岗位快照（与 `facet capability profile resolve` 同参同 digest）后挂到 `card.capabilitySet` 再声明；
     单岗位档案可省略 `--role`，多岗位必须显式 `--role`；`--profile` 与 `--goal` 互斥；
     `--require/--max-tokens/--max-optional` 不能与 `--profile` 混用（档案自带必选/可选/预算）；
     卡已带 `capabilitySet` 时拒覆写；输出带 `profile{file,id,role,requestedPermissions,grantedPermissions}`
     与 `permissionDecisions[]`（走 RBAC 时）。
4. **测试**：`capability-assembly.test.js` +2（显式 optional 选择/排序/与 required 重复优先）、
   `capability-profile.test.js` +1（`role.optional` 进快照与 context、超预算 deferred、未知 id、缺权限 excluded）、
   新增 `test/capability-profile-runtime.test.mjs`（4 端到端：真实仓库 `facet-steward` proposer 经
   `--profile` 声明与 `profile resolve` digest 一致并可 `work show` 读回；冲突/错误码；单岗位默认/optional 生效/
   tight 预算 deferred/未知 id/空目录；权限无授予 PERMISSION_DENIED / RBAC deny / RBAC allow 留痕 / static grant）。

## Out of scope

- 不改 `capability-set/1` 快照 schema / digest 算法（`optional=[]` 时字节等价）。
- 不做团队实例化子系统（仍以档案 + `profile resolve` / `work declare --profile` 为实例化路径）。
- 不做能力归因/修订草稿的 metrics/巡检接线（verify-loop 已交付 CLI，接线另立迭代）。
- 不新增 RBAC 策略存储；不缓存权限裁决。

## 判据（正例 + 负例自证）

- 正例：`facet work declare --card c.json --profile facet-steward --role proposer` → 退出 0，
  `profile{id:"facet-steward",role:"proposer"}`，`capabilitySet.digest=sha256:1e56c65a16f9d8eb53bc80c55da588e4271961a38b574c92a90ea57f78d0b268`
  （与 `capability profile resolve --profile capability-profiles/facet-steward.yaml --role proposer` 一致），
  `work show` 读回同一快照；岗位 `optional:["demo-pack:opt"]` 在目标不命中其触发词时仍以 `why:"optional"` 入选。
- 负例：① 未知 optional id → `UNKNOWN_CAPABILITY`；② optional 超预算/超上限 → `deferred(budget|max_optional)` 不报错；
  ③ `--goal` 与 `--profile` 同给 / 多岗位不给 `--role` / 未知 `--role` / 与 `--require|--max-tokens|--max-optional` 混用
  → `USAGE`（exit 2）；④ 卡已带快照再 `--profile` → `USAGE` 且不覆写、不落卡；⑤ 档案缺失 `PROFILE_NOT_FOUND`、
  空 packs 目录 `INVALID_CATALOG`；⑥ 岗位声明权限无授予或 RBAC deny → `PERMISSION_DENIED`；RBAC allow 才入选并记 verdict/policyId。

## 验证

- 单测：`node --test packages/facet-kernel/src/capability-assembly.test.js packages/facet-kernel/src/capability-profile.test.js test/capability-profile-runtime.test.mjs`
- 回归：`node --test facet/cli/capability-commands.test.mjs test/capability-team-profile.test.mjs test/capability-runtime-auto.test.mjs facet/cli/work-commands.test.mjs`
- 契约：`openspec validate facet-capset-profile-runtime --strict`
- 真实面：仓库 `capability-profiles/facet-steward.yaml` 经 `facet work declare --profile facet-steward --role proposer` 声明（临时 root）→ `facet work show` 读回 digest。
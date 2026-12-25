---
stories: [us-capset-team-profile]
lane: deep
---

# Proposal: facet-capset-team-profile — 团队与岗位能力需求档案：岗位声明目标/必选/权限/预算，Facet 装配成各岗位能力集快照

## Stories

- us-capset-team-profile

## Why（蓝图故事 `us-capset-team-profile`，上一 change 明确 Out of scope）

`facet-capset-runtime-auto` 已把「按目标装配 + RBAC 权限裁决」接进 `work declare`，但装配的输入
仍是一次性的 CLI flags（`--goal/--role/--require/...`）。用户定调的最终形态是：**智能体团队不再
按团队静态隔离 skills 与 MCP**，而是每个团队/岗位维护一份**能力需求档案**（岗位、典型目标、必选
能力、权限申请、预算），由 Facet 解析成该岗位的 capability-set/1 快照 + 上下文清单注入——
同一资源库的能力跨岗位复用（同一原子被两岗位引用，不复制技能文件），且档案里不允许出现
静态隔离字段（skills / mcpServers）作为第二来源。

## What Changes

1. **内核 `packages/facet-kernel/src/capability-profile.js`（新，纯函数）**
   - `CAPABILITY_PROFILE_SCHEMA = "capability-profile/1"`、`CAPABILITY_PROFILE_RESOLVE_SCHEMA = "capability-profile-resolve/1"`、
     `PROFILE_FORBIDDEN_STATIC_KEYS = ["skills","mcpServers","staticSkills","staticMcp","allowedSkills","allowedMcps"]`。
   - `validateCapabilityProfile(profile)` → `{ok, errors[]}`：schema / id（slug）/ roles 非空且 id 唯一 /
     goals 非空 / required/optional/permissions 字符串数组 / budget 仅 `{maxTokens≥1, maxOptional≥0}` 整数；
     顶层与 role 级出现任一静态隔离字段即报错（信息含「静态隔离」）。
   - `resolveCapabilityProfile({profile, catalog, grants, onlyRole})`：每个岗位调 `resolveCapabilitySet`
     （goal = goals 换行拼接，role = role.id，required = role.required，permissions = grants[role.id]，
     budget = profile 级默认 ∪ role 级覆盖）；产 `roles[].snapshot`（capability-set/1）与
     `context[]`（只含 id/pack/kind/ref/summary/cost/why 原子引用，不含正文）与 `atomsReferenced`（去重排序）、`digests`。
   - 权限 fail-closed：档案里的 `permissions` 只是「申请」，是否授予由宿主传 `grants`；必选原子缺权限抛
     `PERMISSION_DENIED`（details.missing），可选原子缺权限落 `excluded(reason=permission)`。
   - 错误码：`INVALID_PROFILE` / `UNKNOWN_ROLE` / `UNKNOWN_CAPABILITY` / `CAPABILITY_BUDGET_EXCEEDED`。
2. **宿主 `lib/capability-profiles.js`（新）**
   - `parseCapabilityProfileText`（YAML/JSON，校验失败 `INVALID_PROFILE`）、`loadCapabilityProfileFile`
     （缺失 `PROFILE_NOT_FOUND`）、`defaultProfilesDir`（deps.profilesDir > `FACET_PROFILES_DIR` > 仓库 `capability-profiles/`）、
     `loadCapabilityProfilesDir`（坏档案进 `skipped` 不静默丢弃，目录缺失 `PROFILE_NOT_FOUND`）。
3. **示例档案 `capability-profiles/facet-steward.yaml`**：id `facet-steward`，两个岗位 `proposer`（必选 tide-explore + tide-goal）
   与 `verifier`（必选 tide-explore + tide-flow），共享 tide-explore 原子但快照 digest 不同。
4. **CLI `facet capability profile list|resolve`**（`facet/cli/capability-commands.mjs`）
   - `profile list [--profiles-dir <dir>]` → `{ok, profilesDir, count, profiles:[{file,id,name,roles}], skipped}`。
   - `profile resolve --profile <file> [--role <id>] [--packs-dir] [--allow-permission]* [--allow-all-permissions]
     [--principal <kind:id> --rbac-policies <file>]` → `{ok, profilePath, packsDir, packs, skipped, resolved}`；
     声明权限走 `lib/rbac-decision.js` 统一裁决点（`--principal + --rbac-policies`），每个岗位输出 `permissionDecisions[]`；
     不授予即不选中；`--role` 未声明 → USAGE exit 2；空目录 → `INVALID_CATALOG`。
5. **内核导出**：`packages/facet-kernel/src/index.js` 导出 `capabilityProfile` 命名空间与具名导出；
   `packages/facet-kernel/package.json` 加 `./capability-profile` 入口。
6. **测试**：`packages/facet-kernel/src/capability-profile.test.js`（6）、`lib/capability-profiles.test.mjs`（5）、
   `test/capability-team-profile.test.mjs`（4，端到端：真实仓库 packs + facet-steward.yaml 两岗位快照、
   RBAC allow/deny/static grant、静态隔离字段拒收、错误码）。

## Out of scope

- 不改 `capability-set/1` 快照 schema / digest 算法，不改 `resolveCapabilitySet` 签名。
- 不做「模板实例化」独立子系统：档案即团队模板的岗位能力声明，实例化 = `profile resolve` 产出的快照。
- 不做能力归因与修订草稿（蓝图故事 `us-capset-verify-loop`，另立 change `facet-capset-verify-loop`）。
- 不新增 RBAC 策略存储（策略由调用方传入/读文件，沿用 `lib/rbac-decision.js`）。

## 判据（正例 + 负例自证）

- 正例：仓库 packs + `capability-profiles/facet-steward.yaml` → `facet capability profile resolve --profile capability-profiles/facet-steward.yaml`
  两岗位快照 selected 均含 `tide-guide:tide-explore`（同一原子，`atomsReferenced` 去重），digest 不同
  （proposer `sha256:1e56c65a…`、verifier `sha256:e2d2c7c0…`），`context[]` 只含原子引用键。
- 负例：① 档案（顶层或岗位级）含 `skills`/`mcpServers` → `INVALID_PROFILE` 且信息含「静态隔离」；
  ② 岗位声明 `permissions:["demo.admin"]` 但无授予 → 必选原子 `PERMISSION_DENIED`（details.missing=["demo.admin"]），
  RBAC deny 同样拒绝，RBAC allow/`--allow-permission` 才选中且记录 verdict/policyId；
  ③ `--role ghost` → USAGE exit 2；④ 空 packs 目录 → `INVALID_CATALOG`；⑤ 缺失档案 → `PROFILE_NOT_FOUND`。

## 验证

- 单测：`node --test packages/facet-kernel/src/capability-profile.test.js lib/capability-profiles.test.mjs test/capability-team-profile.test.mjs`
- 回归：`node --test packages/facet-kernel/src/capability-assembly.test.js facet/cli/capability-commands.test.mjs test/capability-runtime-auto.test.mjs`
- 契约：`openspec validate facet-capset-team-profile --strict`
- 真实面：`facet capability profile list` 与 `profile resolve --profile capability-profiles/facet-steward.yaml`。
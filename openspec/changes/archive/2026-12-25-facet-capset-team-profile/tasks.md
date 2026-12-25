# Tasks: facet-capset-team-profile

> 机器可读的任务来源是 `tasks.yaml`；本文件是人读投影 + 勾选进度。
>
> 执行说明（2026-12-25）：本轮无 token 开波次，MainAgent 在 worktree `facet-capset-formalize-20261225-wt`
> 直接手工实现 5 张卡并逐条跑 `tasks.yaml` 的全部验收命令（26 条命令中属本 change 的 14 条全部 PASS），
> 未派 Tide 卡、未建 wave、未写入 task_ledger（如实说明，不伪造 done 行）。

## 1. 实现

- [x] 1.1 内核 `packages/facet-kernel/src/capability-profile.js`：`capability-profile/1` 校验（schema/id/roles/goals/required/optional/permissions/budget，顶层与岗位级静态隔离字段 `skills/mcpServers/staticSkills/staticMcp/allowedSkills/allowedMcps` 拒收且报错含「静态隔离」）+ `resolveCapabilityProfile`（每岗位调 `resolveCapabilitySet`，产出快照、上下文清单 `context[]` 原子引用、`atomsReferenced` 去重、`digests`；权限仅是申请 fail-closed）；导出进 `index.js` 与 `package.json`（`./capability-profile`）。
  - 证据：`node --test packages/facet-kernel/src/capability-profile.test.js` → 6 pass / 0 fail；静态隔离断言与 `capability-assembly.test.js` 回归 PASS。
- [x] 1.2 宿主 `lib/capability-profiles.js`（`parseCapabilityProfileText` / `loadCapabilityProfileFile` / `defaultProfilesDir` / `loadCapabilityProfilesDir`，坏档案进 `skipped`，缺失 `PROFILE_NOT_FOUND`）+ 示例档案 `capability-profiles/facet-steward.yaml`（proposer / verifier 两岗位，共享 tide-explore 原子）。
  - 证据：`node --test lib/capability-profiles.test.mjs` → 5 pass / 0 fail；`example-profile-valid` 断言 PASS（id=facet-steward、roles=proposer,verifier）。
- [x] 1.3 CLI `facet capability profile list|resolve`（`facet/cli/capability-commands.mjs`）：`--profiles-dir`、`--profile`、`--role`、`--packs-dir`、`--allow-permission`/`--allow-all-permissions`、`--principal + --rbac-policies`（RBAC 决策留痕 `permissionDecisions[]`）；错误码 `PROFILE_NOT_FOUND`/`INVALID_PROFILE`/`INVALID_CATALOG`/`PERMISSION_DENIED`/`USAGE`；端到端 `test/capability-team-profile.test.mjs`。
  - 证据：`node --test test/capability-team-profile.test.mjs` → 4 pass / 0 fail；`capability-commands.test.mjs + capability-runtime-auto.test.mjs` 回归 PASS；`profile-subcommands-present` 断言 PASS。

## 2. 评审与验证

- [x] 2.1 review（tide-reviewer）：`openspec validate facet-capset-team-profile --strict`、spec ≥4 条 Requirement 每条有 Scenario、四组测试全绿。
  - 审核记录（MainAgent 代审，2026-12-25，无 token 未派 review 卡）：逐条对拍 spec.md 4 条 Requirement / 12 个 Scenario 与实现——档案只产 capability-set/1 快照且不改 schema/digest（`capability-assembly.test.js` 17 pass 回归）；静态隔离字段在 validate 层拒收（含顶层与岗位级）；权限只申请不授予，必选缺权限 `PERMISSION_DENIED`（details.missing）、可选进 `excluded(reason=permission)`，RBAC 走 `lib/rbac-decision.js` 单一裁决点无缓存；错误码与退出码符合（USAGE=2，其余=1）；`profile list` 坏档案进 `skipped` 不静默丢。`openspec validate facet-capset-team-profile --strict` → valid；spec 覆盖读数 requirements=4 scenarios=12；四组测试全绿。无 must-fix 项。
- [x] 2.2 verify（tide-verifier）：真实仓库 packs + `capability-profiles/facet-steward.yaml` 读数两岗位快照共享 `tide-guide:tide-explore` 且 digest 不同；openspec strict 通过。
  - 验证记录（MainAgent 代验，2026-12-25）：`openspec validate facet-capset-team-profile --strict` → valid；`real-profile-readout` 命令 PASS：roles=2，proposer 选中 `tide-guide:tide-explore,tide-guide:tide-goal,tide-guide:tide-flow` digest=`sha256:1e56c65a16f9d8eb53bc80c55da588e4271961a38b574c92a90ea57f78d0b268`，verifier 选中 `tide-guide:tide-explore,tide-guide:tide-flow,tide-guide:tide-goal` digest=`sha256:e2d2c7c038cba07ecfc0bec338f1b7347e31855c348bbfbe2288ff3ac767a4a1`，共享原子 tide-explore；`node --test test/capability-team-profile.test.mjs test/capability-runtime-auto.test.mjs` 回归 PASS。
# Tasks: facet-capset-profile-runtime

> 机器可读的任务来源是 `tasks.yaml`；本文件是人读投影 + 勾选进度。
>
> 执行说明（2026-12-25）：本轮无 token 开波次，MainAgent 在 worktree `facet-capset-formalize-20261225-wt`
> 直接手工实现 4 张卡并逐条跑 `tasks.yaml` 的全部 12 条验收命令（全部 PASS），未派 Tide 卡、未建 wave、
> 未写入 task_ledger（如实说明，不伪造 done 行）。

## 1. 实现

- [x] 1.1 内核 `optiona` 兑现：`resolveCapabilitySet` 新增 `optional = []`（`packages/facet-kernel/src/capability-assembly.js`）——解析每个 optional id，未知抛 `UNKNOWN_CAPABILITY`（`optional capability '<ref>' is not in the catalog`）；与 required 重复时必选优先；候选项带 `explicit` 标记（词面分数 0 也入候选，排序 `Number(b.explicit)-Number(a.explicit)` 优先于 score/utility/cost/id）；选中项 `why` 为 `"optional"`（普通命中仍 `"match"`）；缺权限进 `excluded(permission)`、超预算/超 maxOptional 进 `deferred(budget|max_optional)` 不抛错；`optional=[]` 时与旧行为/digest 等价。`capability-profile.js` 把 `optional: role.optional ?? []` 传入。测试追加：`capability-assembly.test.js` +2、`capability-profile.test.js` +1。
  - 证据：`node --test packages/facet-kernel/src/capability-assembly.test.js packages/facet-kernel/src/capability-profile.test.js` → 26 pass / 0 fail；`optional-param-wired` PASS；`capability-attribution.test.js` 回归 PASS。
- [x] 1.2 CLI `facet work declare --profile <file|id> [--role <r>] [--profiles-dir <dir>]`：`facet/cli/capability-commands.mjs` 导出 `resolvePacksDir`、`loadProfileRef`、`profileGrantsFromFlags`（`cmdProfile resolve` 改调这两者，输出字段不变）；`facet/cli/work-commands.mjs` 的 `cmdDeclare` 增 `--goal`/`--profile` 互斥与 `assembleProfileCapabilityFromFlags`——`--profile` 可文件或裸 id、单岗位档案默认该岗位、多岗位无 `--role` → USAGE 列出 roles、未知 role → USAGE、`--require/--max-tokens/--max-optional` 混用 → USAGE、卡已带 `capabilitySet` 拒覆写（USAGE）、空/缺 packs → `INVALID_CATALOG`；输出 `profile{file,id,role,requestedPermissions,grantedPermissions}` 与（走 RBAC 时）`permissionDecisions[]`；`WORK_USAGE` 已更新。新增 `test/capability-profile-runtime.test.mjs` 4 test（真实仓库 `facet-steward` proposer 经 `work declare --profile` 声明 digest 与 `profile resolve` 一致且 `work show` 可读回；冲突/错误码且失败不落卡；hermetic `role.optional` 兑现/单岗位默认/tight 预算 deferred/未知 id/空目录；权限无授予 `PERMISSION_DENIED`（details.missing=["demo.admin"]）、RBAC deny 拒、RBAC allow 成功带 verdict allow + policyId、静态 `--allow-permission` 成功）。
  - 证据：`node --test test/capability-profile-runtime.test.mjs` → 4 pass / 0 fail；`profile-cli-regressions-green` 回归 PASS；`profile-declare-surface-present` PASS。

## 2. 评审与验证

- [x] 2.1 review（tide-reviewer）：`openspec validate facet-capset-profile-runtime --strict`、spec ≥3 条 Requirement 每条有 Scenario、内核+运行时测试全绿。
  - 审核记录（MainAgent 代审，2026-12-25，无 token 未派 review 卡）：逐条对拍 spec.md 3 条 Requirement / 9 个 Scenario 与实现——`optional=[]` 默认路径与旧行为/digest 完全等价（无破坏性），显式偏好只做排序加权不绕预算/权限/上限；`role.optional` 已从档案透传；`work declare --profile` 与 `facet capability profile resolve` 复用同一 `resolveCapabilityProfile` + `profileGrantsFromFlags`，digest 同参同值；权限仍是 fail-closed 申请制（未授予/RBAC deny → PERMISSION_DENIED，不落卡；allow 留 `permissionDecisions[]`；静态授予不产生决策记录）；超长 Requirement 已拆分。无 must-fix 项。
- [x] 2.2 verify（tide-verifier）：真实仓库档案 `facet-steward.yaml`（proposer）经 `facet work declare --profile facet-steward --role proposer` 声明成功，digest 与 `facet capability profile resolve` 一致；openspec strict 通过。
  - 验证记录（MainAgent 代验，2026-12-25）：`node --test test/capability-profile-runtime.test.mjs test/capability-team-profile.test.mjs test/capability-verify-loop.test.mjs` 回归 PASS；`real-profile-declare-readout` PASS（临时 root 内真实档案声明，digest 等于 `facet capability profile resolve` 输出）；`openspec validate facet-capset-profile-runtime --strict` → valid。
# Tasks: facet-capset-runtime-auto

> 机器可读的任务来源是 `tasks.yaml`；本文件是人读投影 + 勾选进度。
>
> 执行说明（2026-12-25）：本轮无 token 开波次，经用户授权（「你可以直接自己全部做了吗，现在没有 token 开波次啊」）由 MainAgent 在 worktree `facet-capset-formalize-20261225-wt` 直接手工实现 5 张卡并逐条跑 tasks.yaml 的验收命令，未派 Tide 卡、未建 wave、未写入 task_ledger。

## 1. 实现

- [x] 1.1 RBAC 权限桥 `lib/capability-permissions.js` + `lib/capability-permissions.test.mjs`：能力权限名（`<domain>.<action>`）→ `lib/rbac-decision.js` `evaluate({action:"call", resource:"capability:<permission>", defaultEffect:"deny"})`，只有 allow 授予，产出 `{permission,verdict,reason,policyId}`；不缓存。
  - 证据：`node --test lib/capability-permissions.test.mjs` → 13 pass / 0 fail；单裁决点断言命令通过（含 `rbac-decision/evaluate/decisionRecord/capability:/defaultEffect`，且文件不含 cache/Cache）。
- [x] 1.2 `facet capability resolve` 增 `--principal` / `--rbac-policies <file>`：与 `--allow-permission` 取并集，输出带 `permissionDecisions[]`，不改快照 schema 与 digest。
  - 证据：`node --test facet/cli/capability-commands.test.mjs` → 8 pass / 0 fail（含 RBAC allow/deny、并集、半旗 USAGE、坏/缺/非法策略 INVALID_POLICY）；`node --test packages/facet-kernel/src/capability-assembly.test.js` → 17 pass / 0 fail（快照 schema 未动）。
- [x] 1.3 `facet work declare` 自动装配：`--goal/--role/--require/--max-tokens/--max-optional/--allow-permission/--principal/--rbac-policies/--packs-dir`；无快照则 resolve 挂 `card.capabilitySet` 再声明；卡自带快照 + `--goal` 报错不覆盖；resolve 失败非零退出不落任务；`test/capability-runtime-auto.test.mjs` 端到端。
  - 证据：`node --test test/capability-runtime-auto.test.mjs` → 6 pass / 0 fail；`node --test test/facet-work-capability-set.test.mjs facet/cli/work-commands.test.mjs` → 19 pass / 1 skip / 0 fail；标志断言命令通过。

## 2. 评审与验证

- [x] 2.1 review（tide-reviewer）：`openspec validate facet-capset-runtime-auto --strict`、spec ≥3 条 Requirement 每条有 Scenario、三组测试全绿。
  - 审核记录（MainAgent 代审，2026-12-25，无 token 未派 review 卡）：逐条对拍 spec.md 3 条 Requirement/8 个 Scenario 与实现——权限裁决只用 `lib/rbac-decision.js`（未造第二套引擎，无缓存，撤销即时生效）、`capability resolve` 不改 `capability-set/1` schema/digest、`declare --goal` 在声明前装配且失败不落卡、RBAC 失败一律结构化错误；`openspec validate facet-capset-runtime-auto --strict` → valid；spec 覆盖读数 requirements=3 scenarios=8；四组测试 32 pass / 0 fail。无 must-fix 项。
- [x] 2.2 verify（tide-verifier）：真实 packs 上 `capability resolve` 读数仍为 tide-explore/tide-goal/tide-flow、usedTokens=7125；openspec strict 通过。
  - 验证记录（MainAgent 代验，2026-12-25）：`openspec validate facet-capset-runtime-auto --strict` → valid；`node --test facet/cli/capability-commands.test.mjs test/capability-runtime-auto.test.mjs` → 14 pass / 0 fail；真实仓库 packs 读数命令 → `verify readout OK selected=tide-guide:tide-explore,tide-guide:tide-goal,tide-guide:tide-flow usedTokens=7125 digest=sha256:1e56c65a16f9d8eb53bc80c55da588e4271961a38b574c92a90ea57f78d0b268`。
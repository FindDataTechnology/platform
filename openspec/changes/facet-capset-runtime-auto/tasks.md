# Tasks: facet-capset-runtime-auto

> 机器可读的任务来源是 `tasks.yaml`；本文件是人读投影 + 勾选进度。

## 1. 实现

- [ ] 1.1 RBAC 权限桥 `lib/capability-permissions.js` + `lib/capability-permissions.test.mjs`：能力权限名（`<domain>.<action>`）→ `lib/rbac-decision.js` `evaluate({action:"call", resource:"capability:<permission>", defaultEffect:"deny"})`，只有 allow 授予，产出 `{permission,verdict,reason,policyId}`；不缓存。
- [ ] 1.2 `facet capability resolve` 增 `--principal` / `--rbac-policies <file>`：与 `--allow-permission` 取并集，输出带 `permissionDecisions[]`，不改快照 schema 与 digest。
- [ ] 1.3 `facet work declare` 自动装配：`--goal/--role/--require/--max-tokens/--max-optional/--allow-permission/--principal/--rbac-policies/--packs-dir`；无快照则 resolve 挂 `card.capabilitySet` 再声明；卡自带快照 + `--goal` 报错不覆盖；resolve 失败非零退出不落任务；`test/capability-runtime-auto.test.mjs` 端到端。

## 2. 评审与验证

- [ ] 2.1 review（tide-reviewer）：`openspec validate facet-capset-runtime-auto --strict`、spec ≥3 条 Requirement 每条有 Scenario、三组测试全绿。
- [ ] 2.2 verify（tide-verifier）：真实 packs 上 `capability resolve` 读数仍为 tide-explore/tide-goal/tide-flow、usedTokens=7125；openspec strict 通过。
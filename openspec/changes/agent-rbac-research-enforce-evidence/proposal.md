---
lane: fix
stories:
  - us-rbac-research-enforce
---

# Change: agent-rbac-research-enforce-evidence

## Why

`us-rbac-research-enforce` 的实现与本地实证已经落地在基线 `66aa4e32f1`：`scripts/rbac-research-upstream.mjs` 对 DAAS SQLite 副本提供 9 个 `/api/research/*` REST 端点的可跑本地试点上游（空库自动建表 + 种子），`rbac/services/research.json` 为 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true`（9 动作、5 角色），`scripts/rbac-local-stack.mjs` 已把 research 纳入本地整套运行栈并通过 `verifyResearchRoles()` 做业务角色隔离实测，`test/rbac-research-upstream.test.mjs` 覆盖 REST façade 读写。

但蓝图故事 `us-rbac-research-enforce` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因而持续把它列为 story gap；同时 A1 `then` 仍写着旧快照 `LOCAL_STACK_VERIFY 18/18 passed`（当前本地栈已纳入 20 个 enforce 服务）。本 change 只做验收收口：核对当前行为、补充清单/角色隔离/栈接线的可执行契约测试、建立 story-evidence change 并登记 `links.changes`，不重复实现运行时逻辑，也不把故事状态手改为 verified。

## Stories

- `us-rbac-research-enforce` — 为投研 research 提供可跑的本地 REST 试点上游，把清单切 enforce 并纳入本地整套运行栈做角色隔离实测（r-owner / r-builder / r-agent）。

## What Changes

1. `test/rbac-research-upstream.test.mjs` 新增 2 条契约测试（原 REST façade 真进程测试保留，共 3/3）：
   - 锁定 `rbac/services/research.json`：`mode=enforce` / `rollout.stage=enforce` / `identity.require=true` / `identity.audience=research` / `guard.unmatched=deny`、9 条动作的 method+path、5 个角色动作矩阵（viewer 只读；alert_operator 可订阅/取消告警但无建/改看板；dashboard_editor 可建/改看板但无告警写；analyst 覆盖取数查询；admin 为 `*`）；
   - 锁定 `scripts/rbac-local-stack.mjs` 对 research 的接线：上游脚本 `scripts/rbac-research-upstream.mjs`、DAAS SQLite 副本路径、代理服务项 `port: 3268 / upstream: 8247` 与 `verifyResearchRoles()` 9 项检查及其检查名。
2. 新增 `openspec/changes/agent-rbac-research-enforce-evidence/acceptance.yaml`：以 `command-succeeds` 将 `us-rbac-research-enforce.A1` 绑定到自包含判据 `node --test test/rbac-research-upstream.test.mjs && node scripts/rbac-onboarding.mjs check --service research`。
3. 新增 `specs/rbac-research/spec.md` 规格增量并同步 `openspec/specs/rbac-research/spec.md`。
4. 在 `product-blueprints/agent-rbac.yaml`：
   - 为 `us-rbac-research-enforce` 登记 `links.changes: [agent-rbac-research-enforce-evidence]`（`status: ready` 保持不改，verified 由 Tide gate/verdict 按证据判定）；
   - 把 A1 `then` 的旧快照 `LOCAL_STACK_VERIFY 18/18 passed` 同步为当前实测口径 `LOCAL_STACK_VERIFY 20/20 passed`（保留 9 端点、RESEARCH_ROLE_SEPARATION 9/9 与四角色隔离判据）；
   - 蓝图 `version: 53 → 54`，追加 `history` v54。

## 判据口径

- `node --test test/rbac-research-upstream.test.mjs` → `tests 3 / pass 3 / fail 0`（真实上游子进程 + 临时空库自动建表种子，9 端点读写 + 清单 enforce/角色矩阵 + 本地栈 9 项探针接线）。
- `FD_REPOS_ROOT=${FD_REPOS_ROOT:-$HOME/finddata} node scripts/rbac-local-stack.mjs up` → `LOCAL_STACK_VERIFY 20/20 passed`（research：viewer 读 200 allow、viewer 写 403、无凭证 401）；`RESEARCH_ROLE_SEPARATION 9/9 passed`（viewer 只读 / alert_operator 订阅+取消告警 201/200 且建看板 403 / dashboard_editor 建+改看板 201/200 且建告警 403 / analyst 取数查询 200 allowed）。
- `node scripts/rbac-onboarding.mjs check --service research` → `RBAC_ONBOARDING_CHECK OK services=1 actions=9 errors=0 warnings=0`（`research [external/enforce] actions=9 roles=5`）。
- 原 A1 的 `18/18` 为早期本地栈快照（当时仅纳入 18 个 enforce 服务）；当前本地栈已纳入 ERP / 农餐酒 / 电商 / 目录 / 知识 / 剧创 / 政心 / 诸思 / 实论 / 文件 / 开放数据 / edu-lti / 万星 / 模拟盘 / lex / wire / research / 知验台 共 20 个 enforce 服务，本次只同步实测口径，不改故事正文语义与 `status: ready`。

## Non-goals

- 不改 `scripts/rbac-research-upstream.mjs`、`scripts/rbac-local-stack.mjs` 或 `rbac/services/research.json` 的运行时行为；
- 不改 `product-blueprints/agent-rbac.yaml` 的故事 `status`（保持 `ready`，不手改 verified）；
- 不改历史归档 change，不重新发布生产。

## Impact

- 测试：`test/rbac-research-upstream.test.mjs`（+2 条契约测试，共 3/3）。
- 文档/规格：`openspec/changes/agent-rbac-research-enforce-evidence/*`、`openspec/specs/rbac-research/spec.md`、`product-blueprints/agent-rbac.yaml`（links + A1 实测快照 + version 54 + history v54）、`docs/tide/sprints/sprint-20261229-032154/pkt-094-change-summary/instance.json`。
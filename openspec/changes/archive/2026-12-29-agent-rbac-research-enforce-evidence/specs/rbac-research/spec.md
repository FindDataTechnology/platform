# Delta for rbac-research

## Purpose

us-rbac-research-enforce 的实现与本地实证已经落地在基线 66aa4e32f1：scripts/rbac-research-upstream.mjs 对 DAAS SQLite 副本提供 9 个 /api/research/* REST 端点的可跑本地试点上游（空库自动建表 + 种子），rbac/services/research.json 为 mode=enforce / rollout.stage=enforce / identity.require=true（9 动作、5 角色），scripts/rbac-local-stack.mjs 已把 research 纳入本地整套运行栈并通过 RESEARCH_ROLE_SEPARATION 9/9 业务角色隔离实证；本规格锁定该清单、试点上游与本地栈实证口径，作为 story-evidence change agent-rbac-research-enforce-evidence 的声明与执行证据口径。

## ADDED Requirements

### Requirement: research 清单 enforce 与四业务角色动作隔离

`rbac/services/research.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: research`、`guard.unmatched: deny`，覆盖 9 条 `/api/research/*` 动作（series 列表/详情、query 取数、alerts 列表/订阅/取消、dashboards 读/建/改）与 5 个角色；角色动作矩阵 MUST 满足：`viewer` 只读并含 `data-query`，`alert_operator` 可订阅/取消告警但不可建/改看板，`dashboard_editor` 可建/改看板但不可写告警，`analyst` 覆盖全部 9 动作（含取数查询），`admin` 为 `*`。

#### Scenario: 清单 enforce 与角色矩阵契约复跑

- **GIVEN** 仓库内 `rbac/services/research.json` 与 `test/rbac-research-upstream.test.mjs`
- **WHEN** 运行 `node --test test/rbac-research-upstream.test.mjs && node scripts/rbac-onboarding.mjs check --service research`
- **THEN** 清单契约测试通过：enforce/identity/guard 字段齐全、9 条动作 method+path 与角色矩阵精确匹配（viewer 只读、alert_operator 告警不可建看板、dashboard_editor 看板不可建告警、analyst 可查询取数、admin=`*`）；onboarding check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=9 errors=0 warnings=0`（`research [external/enforce] actions=9 roles=5`）

### Requirement: DAAS SQLite REST façade 试点上游与本地整套栈实证

`scripts/rbac-research-upstream.mjs` SHALL 对 DAAS SQLite 副本提供 `/health` 与 9 个 `/api/research/*` REST 端点，空库时 MUST 自动建表并种子，读写可用；`scripts/rbac-local-stack.mjs` MUST 把 research 作为 enforce 服务纳入（代理端口 3268、上游 8247、DAAS 副本 `research/daas.db`）并以 `verifyResearchRoles()` 执行 9 项业务角色隔离实测。

#### Scenario: 空库自动建表种子、9 端点读写与角色隔离 9/9 通过

- **GIVEN** 仓库内 `scripts/rbac-research-upstream.mjs`、`scripts/rbac-local-stack.mjs`、`rbac/services/research.json` 与 `test/rbac-research-upstream.test.mjs`；本机存在 `FD_REPOS_ROOT=${FD_REPOS_ROOT:-$HOME/finddata}` 各上游仓、PostgreSQL 5432 与可用 node_modules（缺任一则本地整套栈无法启动）
- **WHEN** 运行 `node --test test/rbac-research-upstream.test.mjs && FD_REPOS_ROOT=${FD_REPOS_ROOT:-$HOME/finddata} node scripts/rbac-local-stack.mjs up`
- **THEN** 契约测试 3/3 通过：子进程真起上游、临时空库自动建表种子、health + series 列表/详情 + query + alerts 创建/列表/删除 + dashboards 创建/读取/更新共 9 端点读写可用，且锁定本地栈接线与 `verifyResearchRoles()` 9 项检查；整套栈输出 `LOCAL_STACK_VERIFY 20/20 passed`（research 行：viewer 读 `200 verdict=allow mode=enforce`、viewer 写 `403`、无凭证 `401`）与 `RESEARCH_ROLE_SEPARATION 9/9 passed`（viewer 只读 200 / 建告警 403；alert_operator 订阅 201 / 取消 200 / 建看板 403；dashboard_editor 建看板 201 / 改看板 200 / 建告警 403；analyst 取数查询 200 allowed）
# Delta for rbac-lex

## Purpose

锁定 `lex`（`fd-lex-api`，FastAPI + SQLite + `INTERNAL_API_TOKEN`）管理面套餐写接口的 RBAC 代理 enforce 契约：`rbac/services/lex.json` 保持 enforce + 可信身份 + 68 动作，viewer 39 / operator 65 / admin 68 共 172 条核心策略模板可直接落库，`scripts/rbac-lex-acceptance.mjs` 真起真实上游（8145）+ 独立 Facet 裁决点（3179，隔离 schema）+ `rbac-proxy`（3214）复跑 shadow → enforce → 撤销/恢复全链路，并验证 RBAC 与 `X-Admin-Token` 管理鉴权两层正交，`test/rbac-lex-enforce.test.mjs` 锁定清单、策略模板与验收脚本证据。

## ADDED Requirements

### Requirement: lex 清单 enforce 与核心角色策略模板
`rbac/services/lex.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: lex`、`guard.unmatched: deny`，覆盖 68 条动作并保留 `viewer/operator/admin` 核心角色与 `customer` / `esign_operator` / `account_manager` / `billing_operator` 业务角色；`rbac-onboarding plan --service lex --json` MUST 产出 viewer 39 / operator 65 / admin 68 共 172 条可直接落库的核心策略模板，且 viewer 不含 `put-api-admin-plans-code`、operator 同时含 `get-api-admin-plans` 与 `put-api-admin-plans-code`。

#### Scenario: A1 契约测试与 onboarding 检查
- **GIVEN** 仓库内 `rbac/services/lex.json`、`test/rbac-lex-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-lex-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service lex`
- **THEN** 契约测试 3/3 通过（清单 enforce + 可信身份 + 68 动作 + 7 角色；172 条核心策略模板全部通过 `validatePolicy`，并保留 customer 37 / esign_operator 50 / account_manager 45 / billing_operator 46 业务角色模板；验收脚本锁定 8145/3179/3214 端口、14 项检查、隔离 schema 与 X-Admin-Token 正交证据）；onboarding check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=68 errors=0`（`lex [external/enforce] actions=68 roles=7`，无本地扫描仓时 `scan=off` warn，有 fd-lex 仓时 `scan=68/68 routes` 零 warn）

### Requirement: lex 真实上游 enforce 验收脚本与 X-Admin-Token 管理鉴权正交
`scripts/rbac-lex-acceptance.mjs` SHALL 真起真实 `fd-lex-api`（8145，FastAPI + SQLite + `INTERNAL_API_TOKEN`）+ 独立 Facet 裁决点（3179，策略面落 tide 库隔离 schema `lex_acceptance`，结束 drop）+ `rbac-proxy`（3214），落库团队授权与 172 条核心角色策略并走 shadow → enforce，复跑输出 `LEX_ENFORCE_ACCEPTANCE 14/14 passed`；缺真实上游、工作树 `node_modules` 或本地 PostgreSQL 时 SHALL 输出 `BLOCKED(needs-environment)` 并 exit 2。

#### Scenario: A1 真实上游复跑与 enforce 闭环
- **GIVEN** 真实 `fd-lex`（`fd-lex/server/fd_lex_api/main.py` 与 `.venv/bin/uvicorn`）、工作树 node_modules、本地 PostgreSQL 5432 且 8145/3179/3214 端口空闲
- **WHEN** 运行 `node scripts/rbac-lex-acceptance.mjs`
- **THEN** shadow → enforce 14 项检查全过：shadow operator PUT 建 `pilot` 套餐 200 allow、viewer GET 200 allow、viewer PUT 转发上游 200 改名 `Shadow Blocked` verdict=deny、operator PUT 200 改名 `Shadow Operator`；enforce 172/172 核心策略落库、viewer GET 200 allow、viewer PUT 403 `RBAC_DENIED` 且套餐名仍 `Shadow Operator`、operator PUT 200 改名 `Enforce OK` 并读回、无 RBAC 凭证 401 `RBAC_IDENTITY_INVALID`、仅带 RBAC 凭证缺 `X-Admin-Token` 放行到上游仍 401 `admin credentials required`（RBAC 与 `X-Admin-Token` 管理鉴权正交）、撤销 `lex-viewer-get-api-admin-plans` 即拒 403、恢复同 ID 即放行 200；结束隔离 schema 已 drop 且三端口无残留监听

### Requirement: 故事场景证据边界
`us-rbac-lex-enforce` 的 A1 场景判据 SHALL 由 `acceptance.yaml` 的 `command-succeeds` 声明与可复跑契约测试/验收脚本产出真实读数；故事 `status` MUST 保持 `ready`，不得手改 `verified`（由 Tide gate/verdict 判定）。

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs agent-rbac-lex-enforce-evidence` 并检视 `product-blueprints/agent-rbac.yaml`
- **THEN** A1 的 dotted 场景声明 valid；`us-rbac-lex-enforce` 的 `links.changes` 含 `agent-rbac-lex-enforce-evidence`；故事 `status` 仍为 `ready`（不手改 `verified`）
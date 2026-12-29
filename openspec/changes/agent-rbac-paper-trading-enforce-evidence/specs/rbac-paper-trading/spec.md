# Delta for rbac-paper-trading

## Purpose

锁定 `paper-trading`（`fd-paper-trading`，FastAPI + SQLite alembic 迁移 + 业务 JWT）账户接口的 RBAC 代理 enforce 契约：`rbac/services/paper-trading.json` 保持 enforce + 可信身份 + 43 动作，viewer 21 / operator 38 / admin 43 共 102 条核心策略模板可直接落库，`scripts/rbac-paper-trading-acceptance.mjs` 真起真实上游（8144）+ 独立 Facet 裁决点（3178，隔离 schema）+ `rbac-proxy`（3213）复跑 shadow → enforce → 撤销/恢复全链路，并验证 RBAC 与业务 JWT 两层鉴权正交，`test/rbac-paper-trading-enforce.test.mjs` 锁定清单、策略模板与验收脚本证据。

## ADDED Requirements

### Requirement: paper-trading 清单 enforce 与核心角色策略模板
`rbac/services/paper-trading.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: paper-trading`、`guard.unmatched: deny`，覆盖 43 条动作并保留 `viewer/operator/admin` 核心角色与 `trader` / `strategy_researcher` / `account_admin` 业务角色；`rbac-onboarding plan --service paper-trading --json` MUST 产出 viewer 21 / operator 38 / admin 43 共 102 条可直接落库的核心策略模板，且 viewer 不含 `post-api-v1-accounts`、operator 同时含 `get-api-v1-accounts` 与 `post-api-v1-accounts`。

#### Scenario: A1 契约测试与 onboarding 检查
- **GIVEN** 仓库内 `rbac/services/paper-trading.json`、`test/rbac-paper-trading-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-paper-trading-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service paper-trading`
- **THEN** 契约测试 3/3 通过（清单 enforce + 可信身份 + 43 动作 + 6 角色；102 条核心策略模板全部通过 `validatePolicy`，并保留 trader 34 / strategy_researcher 29 / account_admin 29 业务角色模板；验收脚本锁定 8144/3178/3213 端口、15 项检查、隔离 schema 与 JWT 正交证据）；onboarding check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=43 errors=0`（`paper-trading [external/enforce] actions=43 roles=6`，无本地扫描仓时 `scan=off` warn）

### Requirement: paper-trading 真实上游 enforce 验收脚本与 JWT 鉴权正交
`scripts/rbac-paper-trading-acceptance.mjs` SHALL 真起真实 `fd-paper-trading`（8144，`alembic upgrade head` 建隔离 SQLite 库 + pilot 注册/登录取业务 JWT）+ 独立 Facet 裁决点（3178，策略面落 tide 库隔离 schema `paper_trading_acceptance`，结束 drop）+ `rbac-proxy`（3213），落库团队授权与 102 条核心角色策略并走 shadow → enforce，复跑输出 `PAPER_TRADING_ENFORCE_ACCEPTANCE 15/15 passed`；缺真实上游、工作树 `node_modules` 或本地 PostgreSQL 时 SHALL 输出 `BLOCKED(needs-environment)` 并 exit 2。

#### Scenario: A1 真实上游复跑与 enforce 闭环
- **GIVEN** 真实 `fd-paper-trading`（`fd_paper_trading/main.py` 与 `.venv/bin/{python,uvicorn,alembic}`）、工作树 node_modules、本地 PostgreSQL 5432 且 8144/3178/3213 端口空闲
- **WHEN** 运行 `node scripts/rbac-paper-trading-acceptance.mjs`
- **THEN** shadow → enforce 15 项检查全过：直连上游 GET `/api/v1/accounts` 200 accounts=0；shadow viewer GET 200 allow、viewer POST 201 建 `shadow-blk` verdict=deny、operator POST 201 建 `shadow-ok` allow、列表 2 条；enforce 102/102 核心策略落库、viewer GET 200 allow、viewer POST 403 `RBAC_DENIED` 且列表无 `enf-blk`、operator POST 201 allow 建 `enf-ok` 且列表 3 条、无 RBAC 凭证 GET 401 `RBAC_IDENTITY_INVALID`、仅带 RBAC 凭证缺业务 JWT 放行到上游仍 401 `unauthorized`（RBAC 与业务 JWT 正交）、撤销 `paper-trading-viewer-get-api-v1-accounts` 即拒 403、恢复同 ID 即放行 200；结束隔离 schema 已 drop 且三端口无残留监听

### Requirement: 故事场景证据边界
`us-rbac-paper-trading-enforce` 的 A1 场景判据 SHALL 由 `acceptance.yaml` 的 `command-succeeds` 声明与可复跑契约测试/验收脚本产出真实读数；故事 `status` MUST 保持 `ready`，不得手改 `verified`（由 Tide gate/verdict 判定）。

#### Scenario: 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs agent-rbac-paper-trading-enforce-evidence` 并检视 `product-blueprints/agent-rbac.yaml`
- **THEN** A1 的 dotted 场景声明 valid；`us-rbac-paper-trading-enforce` 的 `links.changes` 含 `agent-rbac-paper-trading-enforce-evidence`；故事 `status` 仍为 `ready`（不手改 `verified`）

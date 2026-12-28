# rbac-wire Specification

## Purpose

锁定 `wire`（fd-wire-api 公开联系表单写接口）的 RBAC enforce 清单、670 条核心角色策略模板、真实上游验收脚本与不落库/身份凭证边界，作为 `us-rbac-wire-enforce` 故事的声明与执行证据口径。

## Requirements

### Requirement: wire 清单 enforce 与角色策略模板
`rbac/services/wire.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: wire`、`guard.unmatched: deny`，覆盖 285 条动作并保留 `viewer/operator/admin` 核心角色与 5 个业务角色。

#### Scenario: 复跑 wire enforce 契约验收
- **GIVEN** 仓库内 `rbac/services/wire.json`、`test/rbac-wire-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-wire-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service wire`
- **THEN** 契约测试 3/3 通过，锁定 enforce/identity/guard、285 条动作（plans 读 + contact 写）、8 个角色与 670 条核心策略模板（viewer 123 含 `get-api-v1-plans` 不含 `post-api-v1-contact`、operator 262 同时含两条、admin 285 为 `*`），全部模板通过 `validatePolicy`，并保留 5 个业务角色模板（workspace_admin 150 / data_engineer 128 / data_analyst 127 / market_publisher 47 / connector_operator 43）；onboarding check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=285 errors=0`（`wire [external/enforce] roles=8`，无本地扫描仓时 `scan=off` warn；带 `--repos-root` 时 `scan=285/285 routes`）

### Requirement: 真实上游验收脚本与不落库边界
`scripts/rbac-wire-acceptance.mjs` SHALL 真起真实 fd-wire-api（8146）+ 独立 Facet 裁决点（3180，隔离 schema `wire_acceptance`）+ rbac-proxy（3215），落库 670 条核心角色策略并走 shadow → enforce，复跑输出 `WIRE_ENFORCE_ACCEPTANCE 12/12 passed`；缺环境时 SHALL 输出 `BLOCKED(needs-environment)` 并 exit 2。

#### Scenario: 真实上游复跑与落库证据
- **GIVEN** 真实 `fd-wire` 上游（`fd_wire/api/fd_wire_api/app.py` + 现成 SQLite 库 `fd_wire_api.db`）、工作树 node_modules 与本地 PostgreSQL 5432（缺任一则脚本输出 `BLOCKED(needs-environment)` 并 exit 2）
- **WHEN** 运行 `node scripts/rbac-wire-acceptance.mjs`
- **THEN** shadow → enforce 12 项检查全过：shadow viewer GET `/api/v1/plans` 200 allow、viewer POST `/api/v1/contact` 202 落 `SHADOW-BLK` verdict=deny、operator POST 落 `SHADOW-OK` allow；enforce 670 条核心策略落库（active-core=670/670）、viewer GET plans 200 allow、viewer POST contact 403 `RBAC_DENIED` 且 `contact_messages` 无 `ENF-BLK`、operator POST 202 落 `ENF-OK`（status=new）、无凭证 401 `RBAC_IDENTITY_INVALID`、撤销 `wire-viewer-get-api-v1-plans` 即拒 403、恢复即放行 200
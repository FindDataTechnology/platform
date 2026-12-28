# Delta for rbac-shilun

## Purpose

us-rbac-shilun-enforce 的实现与可复跑验收已在上一批工作包（sprint-20261228-122956 pkt-021，提交 5e89ab5f15）落地：rbac/services/shilun.json 为 mode=enforce / rollout.stage=enforce / identity.require=true / guard.unmatched=deny（16 动作、6 角色），scripts/rbac-shilun-acceptance.mjs 真起真实 fd-shilun（8117，临时 SQLite + FD_SHILUN_AUTH_DEV_TOKENS=token1=user_a）+ 独立 Facet 裁决点（3183）+ rbac-proxy（3199），自动落库 viewer 7 / operator 16 / admin 16 共 39 条核心角色策略并走 shadow → enforce；test/rbac-shilun-enforce.test.mjs 锁定清单、39 条策略模板与验收脚本检查项。

## ADDED Requirements

### Requirement: shilun 清单 enforce 与核心角色策略模板
`rbac/services/shilun.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: shilun`、`guard.unmatched: deny`，覆盖 16 条动作并保留 `viewer/operator/admin` 核心角色与 3 个业务角色（`writer` / `document_officer` / `proofreader`）；`rbac-onboarding plan --service shilun --json` MUST 产出 viewer 7 / operator 16 / admin 16 共 39 条可直接落库的核心策略模板，且 viewer 不含 `post-api-v1-writing-projects` 写权限。

#### Scenario: A1 真实上游 shadow 轮
- **GIVEN** 真实 `fd-shilun`（8117，临时 SQLite 库，`FD_SHILUN_AUTH_DEV_TOKENS=token1=user_a` 业务 Bearer 鉴权）与 `rbac-proxy`（3199）
- **WHEN** 运行 `node scripts/rbac-shilun-acceptance.mjs`（先写入团队授权与 viewer 7 / operator 16 / admin 16 共 39 条核心角色策略并以 `--mode shadow` 起代理）
- **THEN** viewer GET `/api/v1/gov/doctypes` 200 allow；viewer POST `/api/v1/writing/projects` 转发上游 201 且响应带 `x-rbac-verdict=deny`、`x-rbac-mode=shadow` 并落库 `shadow-blocked-sl`；operator POST 201 allow 落 `shadow-allowed-sl` 且读回 2 条

### Requirement: shilun 真跑验收脚本与 enforce 闭环
`scripts/rbac-shilun-acceptance.mjs` MUST 真起 `fd-shilun`（8117）+ 独立 Facet 裁决点（3183，策略面落 tide 库隔离 schema `shilun_acceptance`，结束 drop）+ `rbac-proxy`（3199），把 39 条核心策略切 enforce 并按清单重启代理，覆盖未授权写 403 `RBAC_DENIED` 且不落库、operator 写 201 落库、无 RBAC 凭证 401（`RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`）、撤销读策略即拒与恢复同 ID 即放行，以及 RBAC 放行但缺业务 Bearer 上游仍 401（两层鉴权正交）；缺真实上游、工作树 `node_modules` 或 PostgreSQL 时 MUST 输出 `BLOCKED(needs-environment)` 并 exit 2。

#### Scenario: A2 enforce 闭环与撤销恢复
- **GIVEN** `rbac/services/shilun.json` 为 `mode/rollout.stage=enforce`、`identity.require=true`，39 条核心策略 mode 全切 enforce 并重启 `rbac-proxy`
- **WHEN** 依次跑授权读、未授权写、授权写、无凭证与撤销恢复
- **THEN** viewer GET `/api/v1/gov/doctypes` 200 allow；viewer POST `/api/v1/writing/projects` 403 `RBAC_DENIED` 且再查仍 2 条无 `enforce-blocked-sl`；operator POST 201 allow 落 `enforce-allowed-sl` 且再查 3 条；无 RBAC 凭证 GET 401（`RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`）；撤销 `shilun-viewer-get-api-v1-gov-doctypes` 后下一 GET 403、恢复同 ID 后下一 GET 200；RBAC 放行但缺业务 Bearer 上游仍 401 `missing bearer token`

### Requirement: shilun 契约测试与 onboarding 检查
`test/rbac-shilun-enforce.test.mjs` MUST 锁定 shilun 清单 enforce / 16 动作 / 6 角色、39 条核心策略模板可通过 `validatePolicy`、验收脚本 8117/3183/3199 端口与 13 项检查证据串；`rbac-onboarding check` MUST 保持 `errors=0`、`enforce` 覆盖 ≥9 且含 `shilun`。

#### Scenario: A3 契约测试与 onboarding 检查
- **GIVEN** 仓库内全部服务清单、`test/rbac-shilun-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-shilun-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service shilun`
- **THEN** 契约测试 4/4 通过（含 A3：`summary.ok=true`、`errors=0`、`services>=20`、`enforce>=9` 含 `shilun`，本机带 `--repos-root` 时 shilun `scan=16/16` 且 `warnings=0`）；单服务 check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=16 errors=0`（带 `--repos-root /Users/chengsishi/finddata` 时 `warnings=0`、`scan=16/16 routes`）

# rbac-juchuang Specification

## Purpose

锁定剧创 `fd-juchuang`（FastAPI 剧本/流水线/账本/质量/内核 API，带业务 Bearer 鉴权）的 RBAC 代理 enforce 契约：`rbac/services/juchuang.json` 保持 enforce + 可信身份，viewer/operator/admin 核心 189 条策略模板可直接落库，`scripts/rbac-juchuang-acceptance.mjs` 真起真实上游 + 独立 Facet + `rbac-proxy` 复跑 shadow → enforce → 撤销/恢复全链路，并验证 RBAC 身份层与业务鉴权层正交，`test/rbac-juchuang-enforce.test.mjs` 锁定清单、策略模板与 onboarding 检查。

## Requirements

### Requirement: juchuang 清单 enforce 与核心角色策略模板
`rbac/services/juchuang.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: juchuang`、`guard.unmatched: deny`，覆盖 77 条动作并保留 `viewer/operator/admin` 核心角色与 4 个业务角色（`screenwriter` / `storyboard_artist` / `quality_reviewer` / `director`）；`rbac-onboarding plan --service juchuang --json` MUST 产出 viewer 39 / operator 73 / admin 77 共 189 条可直接落库的核心策略模板，且 viewer 不含 `post-api-v1-screenplay-projects` 写权限。

#### Scenario: A1 真实上游 shadow 轮
- **GIVEN** 真实 `fd-juchuang`（8105，临时 SQLite 库，`FD_JUCHUANG_AUTH_DEV_TOKENS=token1=user_a` 业务 Bearer 鉴权）与 `rbac-proxy`（3196）
- **WHEN** 运行 `node scripts/rbac-juchuang-acceptance.mjs`（先写入团队授权与 viewer 39 / operator 73 / admin 77 共 189 条核心角色策略并以 `--mode shadow` 起代理）
- **THEN** viewer GET `/api/v1/screenplay/projects` 200 allow；viewer POST `/api/v1/screenplay/projects` 转发上游 201 且响应带 `x-rbac-verdict=deny`、`x-rbac-mode=shadow` 并落库 `shadow-blocked-jc`；operator POST 201 allow 落 `shadow-allowed-jc` 且读回 2 条

### Requirement: juchuang 真跑验收脚本与 enforce 闭环
`scripts/rbac-juchuang-acceptance.mjs` MUST 真起 `fd-juchuang`（8105）+ 独立 Facet 裁决点（3182，策略面落 tide 库隔离 schema `juchuang_acceptance`，结束 drop）+ `rbac-proxy`（3196），把 189 条核心策略切 enforce 并按清单重启代理，覆盖未授权写 403 `RBAC_DENIED` 且不落库、operator 写 201 落库、无 RBAC 凭证 401（`RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`）、撤销读策略即拒与恢复同 ID 即放行，以及 RBAC 放行但缺业务 Bearer 上游仍 401（两层鉴权正交）；缺真实上游、工作树 `node_modules` 或 PostgreSQL 时 MUST 输出 `BLOCKED(needs-environment)` 并 exit 2。

#### Scenario: A2 enforce 闭环与撤销恢复
- **GIVEN** `rbac/services/juchuang.json` 为 `mode/rollout.stage=enforce`、`identity.require=true`，189 条核心策略 mode 全切 enforce 并重启 `rbac-proxy`
- **WHEN** 依次跑授权读、未授权写、授权写、无凭证与撤销恢复
- **THEN** viewer GET `/api/v1/screenplay/projects` 200 allow（2 条影子项目）；viewer POST 403 `RBAC_DENIED` 且再查仍 2 条无 `enforce-blocked-jc`；operator POST 201 allow 落 `enforce-allowed-jc` 且再查 3 条；无 RBAC 凭证 POST 401（`RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`）；撤销 `juchuang-viewer-get-api-v1-screenplay-projects` 后下一 GET 403、恢复同 ID 后下一 GET 200；RBAC 放行但缺业务 Bearer 上游仍 401 `missing bearer token`

### Requirement: juchuang 契约测试与 onboarding 检查
`test/rbac-juchuang-enforce.test.mjs` MUST 锁定 juchuang 清单 enforce / 77 动作 / 7 角色、189 条核心策略模板可通过 `validatePolicy`、验收脚本 8105/3182/3196 端口与 13 项检查证据串；`rbac-onboarding check` MUST 保持 `errors=0`、`enforce` 覆盖 ≥7 且含 `juchuang`。

#### Scenario: A3 契约测试与 onboarding 检查
- **GIVEN** 仓库内全部服务清单、`test/rbac-juchuang-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-juchuang-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service juchuang`
- **THEN** 契约测试 4/4 通过（含 A3：`summary.ok=true`、`errors=0`、`services>=20`、`enforce>=7` 含 `juchuang`，本机带 `--repos-root` 时 juchuang `scan=77/77` 且 `warnings=0`）；单服务 check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=77 errors=0`（带 `--repos-root /Users/chengsishi/finddata` 时 `warnings=0`、`scan=77/77 routes`）
# Delta for rbac-wanxing

## Purpose

us-rbac-wanxing-enforce 的实现与真实复跑验收已经落地：rbac/services/wanxing.json 为 enforce（86 动作、7 个角色，identity.require=true、guard.unmatched=deny），scripts/rbac-wanxing-acceptance.mjs 真起真实 fd-wanxing Express facade（8143，dummy 上游依赖 + WANXING_CONSOLE_TOKEN）+ 独立 Facet 裁决点（3177）+ rbac-proxy（3212），自动落库 212 条核心角色策略并走 shadow → enforce；

## ADDED Requirements

### Requirement: wanxing 清单 enforce 与角色策略模板
`rbac/services/wanxing.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: wanxing`、`guard.unmatched: deny`，覆盖 86 条动作并保留 `viewer/operator/admin` 核心角色与 4 个业务角色（`console_member/deployment_operator/agent_builder/plan_admin`）；`scripts/rbac-onboarding.mjs plan --service wanxing --json` SHALL 产出 viewer(45)/operator(81)/admin(86) 共 212 条核心策略模板且全部通过 `validatePolicy`，viewer MUST 含 `get-api-wanxing-v1-status` 且不含 `post-api-wanxing-v1-console-collections`。

#### Scenario: 复跑 wanxing enforce 契约验收
- **GIVEN** 仓库内 `rbac/services/wanxing.json`、`test/rbac-wanxing-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-wanxing-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service wanxing`
- **THEN** 契约测试 3/3 通过，锁定 enforce/identity/guard、86 条动作、7 个角色与 212 条核心策略模板；onboarding check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=86 errors=0`（`wanxing [external/enforce] roles=7`，无本地扫描仓时 `scan=off` warn）

### Requirement: 真实上游验收脚本与 Logto 阻塞边界
`scripts/rbac-wanxing-acceptance.mjs` SHALL 真起真实 fd-wanxing Express facade（8143，dummy `SUB2API_BASE_URL`/`PACKS_INTERNAL_BASE_URL` + `WANXING_CONSOLE_TOKEN`）+ 独立 Facet 裁决点（3177）+ rbac-proxy（3212），落库 212 条核心角色策略并走 shadow → enforce，复跑输出 `WANXING_ENFORCE_ACCEPTANCE 11/11 passed`；控制台写落库闭环因缺 Logto 部署者身份 SHALL 显式标注 `BLOCKED(needs-environment)`。

#### Scenario: 真实上游复跑与 Logto 边界标注
- **GIVEN** 真实 `fd-wanxing` 上游（`services/wanxing-facade/index.js`）与可用本地依赖（缺任一则脚本输出 `BLOCKED(needs-environment)` 并 exit 2）
- **WHEN** 运行 `node scripts/rbac-wanxing-acceptance.mjs`
- **THEN** shadow → enforce 11 项检查全过（shadow viewer GET status 200 allow、viewer POST 转发上游 403 verdict=deny、operator POST 上游 403 verdict=allow；enforce 212 条策略落库、viewer GET 200 allow、viewer POST 403 `RBAC_DENIED`、operator POST 越过 RBAC 到上游身份闸 403 `the ops token carries no identity`、仅带 RBAC 凭证缺控制台令牌放行到上游仍 401、无凭证 401、撤销即拒 403、恢复即放行 200），并打印控制台写落库 `BLOCKED(needs-environment)`（待 Logto 环境）
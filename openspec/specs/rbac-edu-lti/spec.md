# rbac-edu-lti Specification

## Purpose

锁定 `edu-lti`（fd-industry-data `edu_assembly.lti.app`）的 RBAC enforce 清单、7 条核心角色策略模板、真实上游验收脚本与真实 IdP 的 BLOCKED(needs-environment) 边界，作为 `us-rbac-edu-lti-enforce` 故事的声明与执行证据口径。

## Requirements

### Requirement: edu-lti 清单 enforce 与角色策略模板
`rbac/services/edu-lti.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: edu-lti`、`guard.unmatched: deny`，覆盖 `GET /lti/login`、`POST /lti/launch`、`POST /lti/deep-link`，并保留 `viewer/operator/admin` 核心角色与业务角色；`scripts/rbac-onboarding.mjs plan --service edu-lti --json` SHALL 产出 7 条 viewer(1)/operator(3)/admin(3) 核心策略模板且全部通过 `validatePolicy`。

#### Scenario: 复跑 edu-lti enforce 契约验收
- **GIVEN** 仓库内 `rbac/services/edu-lti.json`、`test/rbac-edu-lti-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-edu-lti-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service edu-lti`
- **THEN** 契约测试全部通过，锁定 enforce/identity、3 条 LTI 路由、角色动作与 7 条核心策略模板；onboarding check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=3 errors=0`

### Requirement: 真实上游验收脚本与真实 IdP 阻塞边界
`scripts/rbac-edu-lti-acceptance.mjs` SHALL 真起 `edu_assembly.lti.app:app`（8142，缺省）+ 独立 Facet（3176）+ rbac-proxy（3211），落库 7 条策略并走 shadow → enforce，复跑输出 `EDU_LTI_ENFORCE_ACCEPTANCE 11/11 passed`；真实 IdP 登录闭环因无 JWKS SHALL 显式标注 `BLOCKED(needs-environment)`。

#### Scenario: 真实上游复跑与 IdP 边界标注
- **GIVEN** 真实 `fd-industry-data` 上游与可用本地依赖（缺任一则脚本如实 BLOCKED(needs-environment)）
- **WHEN** 运行 `node scripts/rbac-edu-lti-acceptance.mjs`
- **THEN** shadow → enforce 11 项检查全过（viewer GET 307、viewer POST 403 不触达上游、operator POST 放行上游 422 缺 id_token、无凭证 401、撤销即拒恢复即放行），并打印真实 IdP 登录闭环 `BLOCKED(needs-environment)`
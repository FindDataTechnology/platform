# Delta for rbac-zhengxin

## Purpose

us-rbac-zhengxin-enforce 的实现与可复跑验收已经落地在基线 6f31d2aa0c：rbac/services/zhengxin.json 为 mode=enforce / rollout.stage=enforce / identity.require=true / guard.unmatched=deny（20 动作、6 角色），scripts/rbac-zhengxin-acceptance.mjs 真起真实 fd-zhengxin（8106，临时个人层 SQLite + FDZX__AUTH_DEV_TOKENS=token1=user_a）+ 独立 Facet 裁决点（3182）+ rbac-proxy（3197），自动落库 viewer 9 / operator 19 / admin 20 共 48 条核心角色策略并走 shadow → enforce；test/rbac-zhengxin-enforce.test.mjs 锁定清单、48 条策略模板与验收脚本检查项。

## ADDED Requirements

### Requirement: zhengxin 清单 enforce 与核心角色策略模板
`rbac/services/zhengxin.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: zhengxin`、`guard.unmatched: deny`，覆盖 20 条动作并保留 `viewer/operator/admin` 核心角色与 3 个业务角色（`researcher` / `card_editor` / `card_reviewer`）；`rbac-onboarding plan --service zhengxin --json` MUST 产出 viewer 9 / operator 19 / admin 20 共 48 条可直接落库的核心策略模板，且 viewer 不含 `put-api-v1-judgment-prefs` 写权限、operator 含该写权限。

#### Scenario: A1 真实上游 shadow 轮
- **GIVEN** 真实 `fd-zhengxin`（8106，临时个人层 SQLite `personal.db`，`FDZX__AUTH_DEV_TOKENS=token1=user_a` 业务 Bearer 鉴权）与 `rbac-proxy`（3197）
- **WHEN** 运行 `node scripts/rbac-zhengxin-acceptance.mjs`（先写入团队授权与 viewer 9 / operator 19 / admin 20 共 48 条核心角色策略并以 `--mode shadow` 起代理）
- **THEN** viewer GET `/api/v1/me` 200 allow（`user_id=user_a`）；viewer PUT `/api/v1/judgment/prefs` 转发上游 200 且响应带 `x-rbac-verdict=deny`、`x-rbac-mode=shadow` 并落库 `statistical=false`；operator PUT 200 allow 且 `personal=false`

### Requirement: zhengxin 真跑验收脚本与 enforce 闭环
`scripts/rbac-zhengxin-acceptance.mjs` MUST 真起 `fd-zhengxin`（8106）+ 独立 Facet 裁决点（3182，策略面落 tide 库隔离 schema `zhengxin_acceptance`，结束 drop）+ `rbac-proxy`（3197），把 48 条核心策略切 enforce 并按清单重启代理，覆盖未授权写 403 `RBAC_DENIED` 且偏好不变、operator 写 200 且偏好更新、无 RBAC 凭证 401（`RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`）、撤销读策略即拒与恢复同 ID 即放行，以及 RBAC 放行但缺业务 Bearer 上游仍 401（两层鉴权正交）；缺真实上游或工作树 `node_modules` 时 MUST 输出 `BLOCKED(needs-environment)` 并 exit 2。

#### Scenario: A2 enforce 闭环与撤销恢复
- **GIVEN** `rbac/services/zhengxin.json` 为 `mode/rollout.stage=enforce`、`identity.require=true`，48 条核心策略 mode 全切 enforce 并重启 `rbac-proxy`
- **WHEN** 依次跑授权读、未授权写、授权写、无凭证与撤销恢复
- **THEN** viewer GET `/api/v1/me` 200 allow；viewer PUT `/api/v1/judgment/prefs` 403 `RBAC_DENIED` 且再查偏好 `means=true` 不变；operator PUT 200 allow 且再查偏好 `personal=true`；无 RBAC 凭证 GET 401（`RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`）；撤销 `zhengxin-viewer-get-api-v1-me` 后下一 GET 403、恢复同 ID 后下一 GET 200 allow；RBAC 放行但缺业务 Bearer 上游仍 401 `missing bearer token`

### Requirement: zhengxin 契约测试与 onboarding 检查
`test/rbac-zhengxin-enforce.test.mjs` MUST 锁定 zhengxin 清单 enforce / 20 动作 / 6 角色、48 条核心策略模板可通过 `validatePolicy`、验收脚本 8106/3182/3197 端口与 13 项检查证据串；`rbac-onboarding check` MUST 保持 `errors=0`、`enforce` 覆盖 ≥8 且含 `zhengxin`。

#### Scenario: A3 契约测试与 onboarding 检查
- **GIVEN** 仓库内全部服务清单、`test/rbac-zhengxin-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-zhengxin-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service zhengxin`
- **THEN** 契约测试 4/4 通过（含 A3：`ok=true`、`errors=[]`、`services>=20`、`totalActions>=1016`、`enforce>=8` 含 `zhengxin`，本机带 `--repos-root` 时 zhengxin `scan=20/20` 且 `warnings=0`）；单服务 check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=20 errors=0`（带 `--repos-root /Users/chengsishi/finddata` 时 `warnings=0`、`scan=20/20 routes`）
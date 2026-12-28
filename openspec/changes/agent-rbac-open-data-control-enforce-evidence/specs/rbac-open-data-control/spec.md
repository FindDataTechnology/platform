# Delta for rbac-open-data-control

## Purpose

锁定 open-data 控制面（`fd-open-data-mcp`）scope/edge 接口的 RBAC enforce 口径：`rbac/services/open-data-control.json` 为 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true`（9 条动作、6 个角色，viewer 只读、operator 8 条动作且不含删除、admin 为 `*`），`scripts/rbac-open-data-acceptance.mjs` 真起真实上游 `fd-open-data-mcp`（8141，SQLite 57 表 + seed `TEST_IND`）+ 独立 Facet（3175）+ `rbac-proxy`（3210）验证 shadow → enforce 与 RBAC/业务 Bearer 两层鉴权正交；本规格作为 story-evidence change `agent-rbac-open-data-control-enforce-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: open-data-control 清单 enforce 与 scope/edge 动作隔离

`rbac/services/open-data-control.json` SHALL 为 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: open-data-control`、`guard.unmatched: deny`，覆盖 9 条 scope/edge 动作；角色矩阵 MUST 满足 viewer 仅 `get-scopes`、operator 8 条且不含 `delete-scopes-name`、admin 为 `*`；`rbac-onboarding.mjs plan` MUST 生成 18 条核心角色策略模板（viewer 1 / operator 8 / admin 9）并保留 scope_manager/indicator_publisher/edge_operator 业务模板。

#### Scenario: 清单契约与 onboarding 检查复跑

- **GIVEN** 仓库内 `rbac/services/open-data-control.json`、`scripts/rbac-onboarding.mjs` 与 `test/rbac-open-data-enforce.test.mjs`
- **WHEN** 运行 `node --test test/rbac-open-data-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service open-data-control`
- **THEN** 契约测试 `tests 3 / pass 3 / fail 0`（锁定清单 enforce/角色隔离、18 条核心策略模板与验收脚本端口/检查项/团队约束/隔离 schema 断言）；onboarding check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=9 errors=0`（`open-data-control [external/enforce] actions=9 roles=6`；本工作树相邻目录缺 `fd-open-data-mcp` 仓时 `warnings=1` 且跳过扫描，exit 0）

### Requirement: open-data 控制面真跑验收（shadow → enforce 与业务 Bearer 正交）

`scripts/rbac-open-data-acceptance.mjs` SHALL 真起 `fd-open-data-mcp serve --transport http --port 8141`（`SCOPE_API_TOKEN`，SQLite 57 表 + seed `TEST_IND`）、独立 Facet 3175 与 `rbac-proxy` 3210，策略落 `tide` 库内隔离 schema `open_data_acceptance`（结束 drop）；MUST 先落覆盖全动作的团队授权 `open-data-acceptance-team-grant`，再落库带 `teamId: open-data-acceptance` 的 18 条核心角色策略并签发带 `teamId` 的 RBAC 身份凭证（满足「岗位 ⊆ 团队」保存期校验）；MUST 先以 `--mode shadow` 后按清单 enforce 重启代理，输出 15 项检查全 PASS 与 `OPEN_DATA_ENFORCE_ACCEPTANCE 15/15 passed`。

#### Scenario: A1 真跑验收 15/15 通过

- **GIVEN** 仓库内 `scripts/rbac-open-data-acceptance.mjs`、`test/rbac-open-data-enforce.test.mjs`；本机存在真实 `fd-open-data-mcp`（含 `.venv/bin/fd-open-data-mcp` 与 `fd_open_data_mcp/scope_rest.py`）、PostgreSQL 5432 与可用 `node_modules`（缺任一则脚本输出 `BLOCKED(needs-environment)` 并退出 2）
- **WHEN** 运行 `node scripts/rbac-open-data-acceptance.mjs`
- **THEN** 输出 `OPEN_DATA_ENFORCE_ACCEPTANCE 15/15 passed`：上游 SQLite 57 表 + seed `TEST_IND` 直连 GET `/scopes` 200；shadow viewer GET 200 allow、viewer POST 转发上游 200 建 `shadow-blk` 且 `verdict=deny`（列表见 `shadow-blk`）、operator POST 200 allow 建 `shadow-ok`；enforce 18 条核心策略落库、viewer GET 200 allow、viewer POST 403 `RBAC_DENIED` 且列表无 `enf-blk`、operator POST 200 allow 且列表出现 `enf-ok`、无 RBAC 凭证 401、仅带 RBAC 凭证缺 `SCOPE_API_TOKEN` 放行上游仍 401 `unauthorized`（两层鉴权正交）、撤销 `open-data-control-operator-post-scopes` 后 operator POST 即拒 403、恢复同 ID 后 operator POST 200 allow 落 `enf-restored`；结束时隔离 schema `open_data_acceptance` 已 drop
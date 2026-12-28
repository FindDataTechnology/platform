---
lane: fix
stories:
  - us-rbac-open-data-control-enforce
---

# Change: agent-rbac-open-data-control-enforce-evidence

## Why

`us-rbac-open-data-control-enforce` 的实现与真跑验收已经落地在基线 `1f8035da0d`：`rbac/services/open-data-control.json` 为 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true`（9 条 scope/edge 动作、6 个角色），`scripts/rbac-open-data-acceptance.mjs` 真起真实 `fd-open-data-mcp`（8141，SQLite 57 表 + seed `TEST_IND`）、独立 Facet（3175）与 `rbac-proxy`（3210），落库 18 条核心角色策略并走 shadow → enforce；`test/rbac-open-data-enforce.test.mjs` 锁定清单、策略模板与验收检查项。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因而持续判定为 story gap。本包复跑还发现两处真实回归需要修正：①`pkt-102` 岗位继承保存期校验要求岗位声明带团队约束（裸 `viewer/operator/admin` 落库返回 `400 ROLE_TEAM_REQUIRED`，实测 `node scripts/rbac-open-data-acceptance.mjs` 在第一条策略落库即失败），旧验收脚本未落团队授权、未传 `teamId` 且共享 `tide` 策略库；②岗位继承语义下 `viewer` 仅有 1 条 allow 声明，撤销后会回到团队继承而非拒绝，因此撤销/恢复证据改撤 `operator` 的写声明（仍有 7 条声明，收窄清单生效 → 403，恢复同 ID 后放行 200）。本 change 只做验收收口与脚本修复，不改 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-open-data-control-enforce` — open-data 控制面 scope 接口切 enforce，并以真实上游复跑验收 viewer 读 allow、未授权建 scope 403 不落库、授权建 scope 落库及 RBAC 与业务 Bearer 正交（r-owner / r-builder / r-agent）。

## What Changes

1. 修正 `scripts/rbac-open-data-acceptance.mjs` 适配岗位继承约束（`us-rbac-role-inheritance` A2）：
   - 策略面落到 `tide` 库内独立 schema `open_data_acceptance`（`FACET_PG_URI` 带 `search_path`），结束时 `DROP SCHEMA IF EXISTS ... CASCADE`，不再读写共享策略库；
   - 先落一条覆盖 `read/create/update/delete/call` × `*` 的团队授权 `open-data-acceptance-team-grant`，18 条核心策略 `POST /api/rbac/policies` 带 `teamId: "open-data-acceptance"`（Facet 归一化为 `open-data-acceptance:<role>`），签发的 RBAC 身份凭证同步带 `teamId`；
   - 撤销/恢复检查改撤 `open-data-control-operator-post-scopes`：撤销后 operator POST `/scopes` 403 `RBAC_DENIED`，恢复同 ID 后 operator POST 200 allow 并落库 `enf-restored`。
2. `test/rbac-open-data-enforce.test.mjs` 契约测试补充断言：验收脚本使用 `RBAC_TEAM`/`teamId`、`OPEN_DATA_OPERATOR_WRITE_POLICY_ID`、`CREATE SCHEMA`/`DROP SCHEMA IF EXISTS` 与隔离 schema `open_data_acceptance`，并锁定撤销/恢复检查项为 operator（共 3 条，仍全绿）。
3. 新增 `openspec/changes/agent-rbac-open-data-control-enforce-evidence/`：`acceptance.yaml` 以 `command-succeeds` 将 `us-rbac-open-data-control-enforce.A1` 绑定到自包含判据 `node --test test/rbac-open-data-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service open-data-control`；`specs/rbac-open-data-control/spec.md` 规格增量并同步 `openspec/specs/rbac-open-data-control/spec.md`。
4. 在 `product-blueprints/agent-rbac.yaml`：
   - 为 `us-rbac-open-data-control-enforce` 登记 `links.changes: [agent-rbac-open-data-control-enforce-evidence]`（`status: ready` 保持不改，verified 由 Tide gate/verdict 按证据判定）；
   - 蓝图 `version: 57 → 58`，追加 `history` v58。
5. 更新 `docs/rbac-service-onboarding.md` §6.11 复跑说明与 `docs/tide/sprints/sprint-20261229-061321/pkt-050-change-summary/instance.json`。

## 判据口径

- `node --test test/rbac-open-data-enforce.test.mjs` → `tests 3 / pass 3 / fail 0`（清单 enforce/角色隔离、18 条核心策略模板、验收脚本契约与岗位继承隔离约束断言）。
- `node scripts/rbac-open-data-acceptance.mjs` → 真起真实 `fd-open-data-mcp`（8141，57 表 + seed `TEST_IND`）、Facet 3175（schema `open_data_acceptance`）与 `rbac-proxy` 3210，输出 `OPEN_DATA_ENFORCE_ACCEPTANCE 15/15 passed`：shadow viewer POST 转发上游 200 建 `shadow-blk` 且 `verdict=deny`、enforce viewer GET 200 allow、viewer POST 403 `RBAC_DENIED` 且列表无 `enf-blk`、operator POST 200 allow 并在列表出现 `enf-ok`、无 RBAC 凭证 401、仅带 RBAC 凭证缺 `SCOPE_API_TOKEN` 放行到上游仍 401 `unauthorized`（两层鉴权正交）、撤销 operator 写策略即拒 403、恢复同 ID 即放行 200 并建 `enf-restored`；结束时隔离 schema `open_data_acceptance` 已 drop（`information_schema.schemata` 查无此 schema）。
- `node scripts/rbac-onboarding.mjs check --service open-data-control` → `RBAC_ONBOARDING_CHECK OK services=1 actions=9 errors=0 warnings=1`（唯一告警为本工作树相邻目录缺 `fd-open-data-mcp` 仓导致跳过扫描，exit 0；`open-data-control [external/enforce] actions=9 roles=6`）。
- `node scripts/check-story-acceptance-decl.mjs agent-rbac-open-data-control-enforce-evidence` → `1 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml` → `OK — 39 story(ies), version 58`；`openspec validate agent-rbac-open-data-control-enforce-evidence --strict` → valid；`git diff --check` 无输出 exit 0。

## Non-goals

- 不改 `rbac/services/open-data-control.json`、`scripts/rbac-proxy.mjs`、`facet/rbac-routes.js`、`lib/rbac-decision.js` 或上游 `fd-open-data-mcp` 的运行时行为；
- 不改动历史归档或 `product-blueprints/*.yaml` 的故事 `status`（保持 `ready`，不手改 `verified`）；
- 不在本轮重新发布生产。

## Impact

- 脚本/测试：`scripts/rbac-open-data-acceptance.mjs`、`test/rbac-open-data-enforce.test.mjs`。
- 文档：`product-blueprints/agent-rbac.yaml`、`docs/rbac-service-onboarding.md`、`openspec/changes/agent-rbac-open-data-control-enforce-evidence/*`、`openspec/specs/rbac-open-data-control/spec.md`、`docs/tide/sprints/sprint-20261229-061321/pkt-050-change-summary/instance.json`。
---
lane: fix
stories:
  - us-rbac-lex-enforce
---

# Change: agent-rbac-lex-enforce-evidence

## Why

`us-rbac-lex-enforce` 的实现与可复跑验收已经落地在基线 `a20f6dae2d`（前序 `sprint-20261229-092128/pkt-001` 落地的验收脚本/契约测试，及更早的 `c524cb4ca0` / `af3f58f07c`）：`rbac/services/lex.json` 为 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true` / `identity.audience=lex` / `guard.unmatched=deny`（68 动作、7 角色），`scripts/rbac-lex-acceptance.mjs` 真起真实 `fd-lex-api`（FastAPI + SQLite + `INTERNAL_API_TOKEN`，8145）+ 独立 Facet 裁决点（3179，tide 库隔离 schema `lex_acceptance`，结束 drop）+ `rbac-proxy`（3214），落库团队授权 `lex-acceptance` + viewer 39 / operator 65 / admin 68 共 172 条核心角色策略并走 shadow → enforce；`test/rbac-lex-enforce.test.mjs` 锁定清单、172 条策略模板与验收脚本 14 项检查证据串。

但该批次只落地了实现与测试，蓝图故事 `us-rbac-lex-enforce` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 实时缺口扫描因此仍把它列为 story gap（`linked changes: (none)` / `无活跃/已归档载体 change`），声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体（change + `acceptance.yaml` + 规格增量 + `links.changes` 登记），复跑既有真实验收与契约测试确认行为未漂移，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-lex-enforce` — lex 管理面套餐写接口切 enforce：在带 `X-Admin-Token` 的 lex 管理面上验证 viewer 读 allow、未授权改套餐 403 且名称不变、operator 改套餐 200 落库，证明 RBAC 与 `X-Admin-Token` 管理鉴权正交。

## What Changes

1. 新增 change `openspec/changes/agent-rbac-lex-enforce-evidence/`：`.openspec.yaml`、`proposal.md`、`acceptance.yaml`、`tasks.md` 与 `specs/rbac-lex/spec.md`，并同步主规格 `openspec/specs/rbac-lex/spec.md`。
2. `product-blueprints/agent-rbac.yaml`：
   - 为 `us-rbac-lex-enforce` 登记 `links.changes: [agent-rbac-lex-enforce-evidence]`（`status: ready` 保持不改）；
   - 蓝图 `version: 63 → 64` 并追加 `history` v64 记录本次收口口径。
3. `docs/rbac-service-onboarding.md` §6.15 补充 2026-12-29 复跑实测与故事证据载体说明。
4. 补全 `docs/tide/sprints/sprint-20261229-095739/pkt-019-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。
5. 复核既有 `scripts/rbac-lex-acceptance.mjs`、`test/rbac-lex-enforce.test.mjs` 与 `rbac/services/lex.json` 在收口基线上未漂移（本包不改动运行时实现与验收脚本）。

## 判据口径

- `node scripts/rbac-lex-acceptance.mjs` → `LEX_ENFORCE_ACCEPTANCE 14/14 passed`（真起 fd-lex-api 8145（FastAPI + SQLite + `INTERNAL_API_TOKEN`）+ Facet 3179 + rbac-proxy 3214，在 tide 库隔离 schema `lex_acceptance` 落团队授权 `lex-acceptance` + viewer 39 / operator 65 / admin 68 共 172 条核心策略并走 shadow → enforce：shadow operator PUT 建 `pilot` 套餐 200 allow、viewer GET 200 allow、viewer PUT 转发上游 200 改名 `Shadow Blocked` verdict=deny、operator PUT 200 改名 `Shadow Operator`；enforce 172/172 策略落库、viewer GET 200 allow（name=Shadow Operator）、viewer PUT 403 `RBAC_DENIED` 且套餐名仍 `Shadow Operator`、operator PUT 200 改名 `Enforce OK` 并读回、无 RBAC 凭证 401 `RBAC_IDENTITY_INVALID`、仅带 RBAC 凭证缺 `X-Admin-Token` 放行到上游仍 401 `admin credentials required`（两层鉴权正交）、撤销 `lex-viewer-get-api-admin-plans` 即拒 403、恢复即放行 200；结束隔离 schema 已 drop、三端口无残留监听）。
- `node --test test/rbac-lex-enforce.test.mjs` → `tests 3 / pass 3 / fail 0`（清单 enforce 与套餐读写动作按角色隔离、172 条核心策略模板可直接落库且保留四个业务角色模板、验收脚本锁定 8145/3179/3214 端口与 14 项检查项）。
- `node scripts/rbac-onboarding.mjs check --service lex --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=68 errors=0 warnings=0`（`lex [external/enforce] actions=68 roles=7 scan=68/68 routes`）；无真实上游仓的默认布局 `check --service lex` → `warnings=1`（scan=off 环境提示）仍 exit 0。

## Non-goals

- 不改 `rbac/services/lex.json`、`scripts/rbac-proxy.mjs`、`scripts/rbac-lex-acceptance.mjs` 或上游 `fd-lex` 的运行时行为；
- 不改 `test/rbac-lex-enforce.test.mjs`（已覆盖清单、172 条策略模板与验收脚本 14 项检查）；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 规格/文档：`openspec/changes/agent-rbac-lex-enforce-evidence/*`、`openspec/specs/rbac-lex/spec.md`、`product-blueprints/agent-rbac.yaml`（links + version 64 + history v64）、`docs/rbac-service-onboarding.md`（§6.15 故事证据载体说明）、`docs/tide/sprints/sprint-20261229-095739/pkt-019-change-summary/instance.json`。
- 代码：无运行时改动（复用既有 `scripts/rbac-lex-acceptance.mjs` 与 `test/rbac-lex-enforce.test.mjs`）。
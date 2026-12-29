---
lane: fix
stories:
  - us-rbac-paper-trading-enforce
---

# Change: agent-rbac-paper-trading-enforce-evidence

## Why

`us-rbac-paper-trading-enforce` 的实现与可复跑验收已经落地在基线 `a20f6dae2d`（前序 `sprint-20261229-092128/pkt-020` 等提交）：`rbac/services/paper-trading.json` 为 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true` / `identity.audience=paper-trading` / `guard.unmatched=deny`（43 动作、6 角色），`scripts/rbac-paper-trading-acceptance.mjs` 真起真实 `fd-paper-trading`（8144，SQLite alembic 迁移 + pilot 注册登录 JWT）+ 独立 Facet 裁决点（3178，tide 库隔离 schema `paper_trading_acceptance`，结束 drop）+ `rbac-proxy`（3213），落库团队授权 + viewer 21 / operator 38 / admin 43 共 102 条核心角色策略并走 shadow → enforce；`test/rbac-paper-trading-enforce.test.mjs` 锁定清单、102 条策略模板、验收脚本 15 项检查与 JWT 鉴权正交。

但该批次只落地了实现与测试，蓝图故事 `us-rbac-paper-trading-enforce` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 实时缺口扫描因此仍把它列为 story gap（`linked changes: (none)` / `无活跃/已归档载体 change`），声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体（change + `acceptance.yaml` + 规格增量 + `links.changes` 登记），复跑既有真实验收与契约测试确认行为未漂移，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-paper-trading-enforce` — paper-trading 账户接口切 enforce：在 JWT 鉴权的模拟交易账户服务上验证 viewer 读 allow、未授权建账户 403 且不落库、operator 建账户 201 落库，证明 RBAC 与业务 JWT 正交、金融类写接口不改代码即可 enforce。

## What Changes

1. 新增 change `openspec/changes/agent-rbac-paper-trading-enforce-evidence/`：`.openspec.yaml`、`proposal.md`、`acceptance.yaml`、`tasks.md` 与 `specs/rbac-paper-trading/spec.md`，并同步主规格 `openspec/specs/rbac-paper-trading/spec.md`。
2. `product-blueprints/agent-rbac.yaml`：
   - 为 `us-rbac-paper-trading-enforce` 登记 `links.changes: [agent-rbac-paper-trading-enforce-evidence]`（`status: ready` 保持不改）；
   - 蓝图 `version: 62 → 63` 并追加 `history` v63 记录本次收口口径。
3. `docs/rbac-service-onboarding.md` §6.14 补充 2026-12-29 复跑实测与故事证据载体说明。
4. 补全 `docs/tide/sprints/sprint-20261229-095739/pkt-026-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。

## 判据口径

- `node scripts/rbac-paper-trading-acceptance.mjs` → `PAPER_TRADING_ENFORCE_ACCEPTANCE 15/15 passed`（真起 `fd_paper_trading.main:app` 8144（`alembic upgrade head` 建隔离 SQLite 库 + 注册/登录 pilot 取业务 JWT，直连 GET `/api/v1/accounts` 200 accounts=0）+ Facet 3178（隔离 schema `paper_trading_acceptance`）+ `rbac-proxy` 3213；shadow：viewer GET 200 allow、viewer POST 201 建 `shadow-blk` verdict=deny、operator POST 201 建 `shadow-ok`、列表 2 条；enforce：102/102 核心策略落库、viewer GET 200 allow、viewer POST 403 `RBAC_DENIED` 且列表无 `enf-blk`、operator POST 201 allow 建 `enf-ok` 列表 3 条、无 RBAC 凭证 401 `RBAC_IDENTITY_INVALID`、仅带 RBAC 凭证缺业务 JWT 放行到上游仍 401 `unauthorized`（JWT 鉴权正交）、撤销 `paper-trading-viewer-get-api-v1-accounts` 即拒 403、恢复同 ID 即放行 200；结束隔离 schema 已 drop、三端口已释放）。
- `node --test test/rbac-paper-trading-enforce.test.mjs` → `tests 3 / pass 3 / fail 0`（清单 enforce 与角色隔离、viewer 21 / operator 38 / admin 43 共 102 条核心策略模板与 92 条业务角色模板 `validatePolicy` 通过、验收脚本端口/检查项/JWT 正交/隔离 schema 契约）。
- `node scripts/rbac-onboarding.mjs check --service paper-trading` → `RBAC_ONBOARDING_CHECK OK services=1 actions=43 errors=0 warnings=1`（`paper-trading [external/enforce] actions=43 roles=6 scan=off`，warning 为相邻目录缺 fd-paper-trading 仓跳过扫描）。

## Non-goals

- 不改 `rbac/services/paper-trading.json`、`scripts/rbac-paper-trading-acceptance.mjs`、`scripts/rbac-proxy.mjs` 或上游 `fd-paper-trading` 的运行时行为；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 规格/文档：`openspec/changes/agent-rbac-paper-trading-enforce-evidence/*`、`openspec/specs/rbac-paper-trading/spec.md`、`product-blueprints/agent-rbac.yaml`（links + version 63 + history v63）、`docs/rbac-service-onboarding.md`（§6.14 故事证据载体说明）、`docs/tide/sprints/sprint-20261229-095739/pkt-026-change-summary/instance.json`。
- 无新增运行时依赖。

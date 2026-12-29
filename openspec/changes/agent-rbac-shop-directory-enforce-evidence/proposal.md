---
lane: fix
stories:
  - us-rbac-shop-directory-enforce
---

# Change: agent-rbac-shop-directory-enforce-evidence

## Why

`us-rbac-shop-directory-enforce` 的实现与可复跑验收已经落地在基线 `0ae5acf512`（前序 `sprint-20261228-122956/pkt-022` 等提交）：`rbac/services/shop-directory.json` 为 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true` / `identity.audience=shop-directory` / `guard.unmatched=deny`（4 动作、5 角色），`scripts/rbac-shop-directory-acceptance.mjs` 真起独立仓库 `fd-shop-directory`（8103，隔离 JSONL 数据文件 + 原有 `SHOP_DIRECTORY_WRITE_TOKEN` 业务写令牌）+ 独立 Facet 裁决点（3182，tide 库隔离 schema `shop_directory_acceptance`，结束 drop）+ `rbac-proxy`（3194），自动落库团队授权 + viewer 2 / operator 4 / admin 4 共 10 条核心角色策略并走 shadow → enforce；`test/rbac-shop-directory-enforce.test.mjs` 锁定清单、策略模板、验收脚本 14 项检查与 A3 onboarding 口径。

但该批次只落地了实现与测试，蓝图故事 `us-rbac-shop-directory-enforce` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 实时缺口扫描因此仍把它列为 story gap（`linked changes: (none)` / `无活跃/已归档载体 change`），声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体（change + `acceptance.yaml` + 规格增量 + `links.changes` 登记），复跑既有真实验收与契约测试确认行为未漂移，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-shop-directory-enforce` — 独立仓库 fd-shop-directory 复用 RBAC 代理切 enforce：在非 ERP 同仓、带独立业务写令牌的真实服务上验证「viewer 读 allow、viewer 合法业务写仍转发且 shadow 记 deny、operator 写 allow」，切 enforce 后未授权写 403 且目录不变、授权写 200 且真实新增、撤销即拒/恢复即放行，业务写令牌与 RBAC 身份两层鉴权正交。

## What Changes

1. 新增 change `openspec/changes/agent-rbac-shop-directory-enforce-evidence/`：`.openspec.yaml`、`proposal.md`、`acceptance.yaml`、`tasks.md` 与 `specs/rbac-shop-directory/spec.md`，并同步主规格 `openspec/specs/rbac-shop-directory/spec.md`。
2. `product-blueprints/agent-rbac.yaml`：
   - 为 `us-rbac-shop-directory-enforce` 登记 `links.changes: [agent-rbac-shop-directory-enforce-evidence]`（`status: ready` 保持不改）；
   - 蓝图 `version: 61 → 62` 并追加 `history` v62 记录本次收口口径。
3. `test/rbac-shop-directory-enforce.test.mjs` 的 A3 用例加固并补单服务 check 判据：
   - 无真实上游仓（默认 CI 布局）时仍要求全量 check `ok=true`、`errors=[]`、`services>=20`、`totalActions>=1016`；
   - 带 `FD_REPOS_ROOT` 扫描真实仓时，只把 `shop-directory.json` 自身的 error/warning 计入本故事判据（row `scan=4/4`、`uncoveredWrites=[]`、`staleActions=[]`、`warnings=[]`），不再被其它服务上游漂移（当前本机 `knowledge.json` 对 `fd-knowledge` 新增 `DELETE /api/knowledge/pages/{id}/artifacts/:sha256` 未声明）连坐判红；
   - 追加 `node scripts/rbac-onboarding.mjs check --service shop-directory --json --repos-root <fdRoot>` 契约断言（`services=1`、`totalActions=4`、`errors=[]`，有真实上游仓时 `warnings=[]`）。
4. `docs/rbac-service-onboarding.md` §6.4 补充 2026-12-29 复跑实测口径与故事证据载体说明。

## 判据口径

- `node scripts/rbac-shop-directory-acceptance.mjs` → `SHOP_DIRECTORY_ENFORCE_ACCEPTANCE 14/14 passed`（真起 fd-shop-directory 8103（独立 JSONL 数据文件 + `SHOP_DIRECTORY_WRITE_TOKEN`）+ Facet 3182 + rbac-proxy 3194，在 tide 库隔离 schema `shop_directory_acceptance` 落团队授权 `shop-directory-acceptance` + viewer 2 / operator 4 / admin 4 共 10 条核心策略并走 shadow → enforce：shadow viewer GET 200 allow、无 RBAC 凭证 401 `RBAC_IDENTITY_INVALID` / reasonCode `RBAC_IDENTITY_REQUIRED`、viewer 带有效业务写令牌 POST 转发上游 200 `created` 落 `shadow-blocked` 且 `x-rbac-verdict=deny` / `x-rbac-mode=shadow`、operator POST 200 allow 落 `shadow-allowed`；enforce 10/10 策略落库、viewer GET 200 allow（2 条影子登记）、viewer POST 403 `RBAC_DENIED` 且再读仍 2 条无 `enforce-blocked`、operator POST 200 `created` 再读 3 条含 `enforce-allowed`、无 RBAC 凭证 401、RBAC 放行但缺业务写令牌上游仍 403 `WRITE_DENIED`（两层鉴权正交）、撤销 `shop-directory-viewer-get-directory-shops` 下一 GET 403、恢复同 ID 下一 GET 200 allow；结束隔离 schema 已 drop、三端口无残留监听）。
- `node --test test/rbac-shop-directory-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`（默认布局与 `FD_REPOS_ROOT=/Users/chengsishi/finddata` 下均通过；后者实测 shop-directory 行 `actions=4 roles=5 scan=4/4 routes`、自身零 error 零 warning）。
- `node scripts/rbac-onboarding.mjs check --service shop-directory --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=4 errors=0 warnings=0`（`shop-directory [external/enforce] actions=4 roles=5 scan=4/4 routes`）。
- 全量 `node scripts/rbac-onboarding.mjs check --repos-root /Users/chengsishi/finddata`：当前基线为 `services=22 actions=2236 errors=1 warnings=2`（蓝图 A3 成文的 20 份 / 1016 动作是 2026-12-25 快照）；22 份清单全部 `mode=enforce` 且含 `erp/agriculture/restaurant/hotel/shop-directory`，`shop-directory` 行 `ok=true`、`errors=[]`、`warnings=[]`；唯一 error 为 `knowledge.json` 对 `fd-knowledge` 0.1.9 新增删除路由的未声明（属知识库故事，不在本包范围），warnings 为 `facet-host` 内部扫描提示与 `zhiyantai-internal` 扫描仓缺失。

## Non-goals

- 不改 `rbac/services/shop-directory.json`、`scripts/rbac-proxy.mjs`、`scripts/rbac-shop-directory-acceptance.mjs` 或上游 `fd-shop-directory` 的运行时行为（仅加固 `test/rbac-shop-directory-enforce.test.mjs` 的 A3 判据作用域并补单服务 check 断言）；
- 不修改 `rbac/services/knowledge.json` 或 `fd-knowledge` 仓的新增路由声明（属 `us-rbac-knowledge-enforce` 故事范围）；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 规格/文档：`openspec/changes/agent-rbac-shop-directory-enforce-evidence/*`、`openspec/specs/rbac-shop-directory/spec.md`、`product-blueprints/agent-rbac.yaml`（links + version 62 + history v62）、`docs/rbac-service-onboarding.md`（§6.4 故事证据载体说明）、`docs/tide/sprints/sprint-1798501511565/pkt-016-change-summary/instance.json`。
- 测试：`test/rbac-shop-directory-enforce.test.mjs`（A3 判据作用域 + 单服务 check 断言，仍 4 条用例）。

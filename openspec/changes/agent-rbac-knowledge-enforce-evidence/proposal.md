---
lane: fix
stories:
  - us-rbac-knowledge-enforce
---

# Change: agent-rbac-knowledge-enforce-evidence

## Why

`us-rbac-knowledge-enforce`（Node/Express 知识库 fd-knowledge 复用 RBAC 代理切 enforce）的实现与可复跑验收已经落在基线 `e3d649d983` 与 sprint 集成（前序 pkt 落地的验收脚本/契约测试，及更早的 `c9...`/2026-12-25 试点）：

- `rbac/services/knowledge.json`：`mode=enforce` / `rollout.stage=enforce` / `identity.require=true` / `identity.audience=knowledge` / `guard.unmatched=deny`，52 动作、7 角色（viewer 23 / operator 47 / admin 52 核心角色 + knowledge_editor / reviewer / feed_operator / publisher 业务角色），Express 正则参数 `:id(*)` 已规范为 `{id}`；
- `scripts/rbac-knowledge-acceptance.mjs`：真起真实 `fd-knowledge`（Node/Express + 零依赖 `node:sqlite`，8104）+ 独立 Facet 裁决点（3168，策略面落 tide 库隔离 schema `knowledge_acceptance`，结束 drop）+ `rbac-proxy`（3195），落库团队授权 `knowledge-acceptance` + viewer 23 / operator 47 / admin 52 共 122 条核心角色策略并走 shadow → enforce，输出 13 项检查与 `KNOWLEDGE_ENFORCE_ACCEPTANCE 13/13 passed`；
- `test/rbac-knowledge-enforce.test.mjs`：4 条契约测试锁定清单 enforce / 52 动作 / 7 角色、122 条核心策略模板可落库且保留业务角色模板（knowledge_editor 39 / reviewer 26 / feed_operator 31 / publisher 29）、验收脚本 8104/3168/3195 端口与 13 项检查证据串，以及全量清单 onboarding check ≥20 服务且 enforce 覆盖 ≥6（含 knowledge）与 knowledge 52/52 路由覆盖。

但该批次只落地了实现与测试，蓝图故事 `us-rbac-knowledge-enforce` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此仍把它列为 story gap（`linked changes: (none)` / `无活跃/已归档载体 change`），声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体（change + `acceptance.yaml` + 规格增量 + `links.changes` 登记），复跑既有真实验收与契约测试确认行为未漂移，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-knowledge-enforce` — 作为 r-owner，我希望在一个非 Python、非 ERP 同仓的 Node/Express 服务上完成角色策略落库、shadow 观察与 enforce 三项实证，以便接入机制被证明对 FastAPI 与 Express 两类上游都成立，而不是绑定某个语言栈。

## What Changes

1. 新增 change `openspec/changes/agent-rbac-knowledge-enforce-evidence/`：`.openspec.yaml`、`proposal.md`、`acceptance.yaml`（3 条 `command-succeeds` 场景声明）、`tasks.yaml`、`tasks.md` 与 `specs/rbac-knowledge/spec.md`，并同步主规格 `openspec/specs/rbac-knowledge/spec.md`。
2. `product-blueprints/agent-rbac.yaml`：
   - 为 `us-rbac-knowledge-enforce` 登记 `links.changes: [agent-rbac-knowledge-enforce-evidence]`（`status: ready` 保持不改）；
   - 蓝图 `version: 65 → 66` 并追加 `history` v66 记录本次收口口径。
3. `docs/rbac-service-onboarding.md` §6.5 补充 2026-12-29 复跑实测与故事证据载体说明。
4. 补全 `docs/tide/sprints/sprint-1798513213040/pkt-033-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。
5. 复核既有 `scripts/rbac-knowledge-acceptance.mjs`、`test/rbac-knowledge-enforce.test.mjs` 与 `rbac/services/knowledge.json` 在收口基线上未漂移。
6. 加固 `scripts/rbac-knowledge-acceptance.mjs` 的 `callProxy`：对代理转发前瞬时 `503 RBAC_UNAVAILABLE`（响应无 `x-rbac-verdict`）做 20×250ms 有限重试，真实 `403 RBAC_DENIED` 不重试；`test/rbac-knowledge-enforce.test.mjs` 补对应断言（避免 enforce 首请求偶发 503 被误判为验收失败；不改运行时实现）。

## 判据口径

- A1（shadow 轮）：`node scripts/rbac-knowledge-acceptance.mjs` → `KNOWLEDGE_ENFORCE_ACCEPTANCE 13/13 passed`（真起 fd-knowledge 8104（Node/Express，零依赖 `node:sqlite`，空知识包起步）+ Facet 3168 隔离 schema `knowledge_acceptance` + rbac-proxy 3195；团队授权 `knowledge-acceptance` + viewer 23 / operator 47 / admin 52 共 122 条核心策略先落 shadow：viewer GET `/api/knowledge/health` 200 allow（`conceptCount=0`）；viewer POST `/api/knowledge/pages` 转发上游 201 + `x-rbac-verdict=deny`、`x-rbac-mode=shadow`（落 `shadow-blocked-know`）；operator POST 201 allow（`shadow-allowed-know`），再读 2 页含两影子页）。
- A2（enforce 轮）：同一策略集切 enforce 并重启代理，122/122 核心策略 `mode=enforce`；viewer GET `/api/knowledge/health` 200 allow（`conceptCount=2`）；viewer POST 403 `RBAC_DENIED` 且再读仍 2 页、无 `enforce-blocked-know`；operator POST 201（`enforce-allowed-know`）且再读 3 页；无 RBAC 凭证 GET 401 `RBAC_IDENTITY_INVALID`；撤销 `knowledge-viewer-get-api-knowledge-health` 下一 GET 403、恢复同 ID 下一 GET 200 allow。
- A3（契约与全量 onboarding check）：`node --test test/rbac-knowledge-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`（清单 enforce + 52 动作 + 7 角色；122 条核心策略模板全部通过 `validatePolicy` 且保留 4 个业务角色模板；验收脚本锁定 8104/3168/3195 端口、122 条模板与 13 项检查；全量 check `ok=true`、`services>=20`、`errors=[]`、enforce 覆盖 ≥6 含 knowledge，带真实 fd-knowledge 仓时 `scan=52/52`、`uncoveredWrites=[]`、`staleActions=[]`）；单服务 `node scripts/rbac-onboarding.mjs check --service knowledge --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=52 errors=0 warnings=0`（`knowledge [external/enforce] actions=52 roles=7 scan=52/52 routes`）；全量 check 当前 `services=22 actions=2266 errors=0`（22 份全部 enforce；warnings 为 `facet-host` 内部系统未配 scan 与 `zhiyantai-internal` 半成品仓缺失，蓝图 A3 的 20/1016 为 2026-12-25 快照）。

## Non-goals

- 不改 `rbac/services/knowledge.json`、`scripts/rbac-proxy.mjs` 或上游 `fd-knowledge` 的运行时行为；`scripts/rbac-knowledge-acceptance.mjs` 仅加转发前瞬时 503 有限重试，不改 13 项验收判据；
- 不改 `test/rbac-knowledge-enforce.test.mjs` 既有 4 条判据语义（仅在验收脚本锁定用例中补 503 有限重试断言）；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 规格/文档：`openspec/changes/agent-rbac-knowledge-enforce-evidence/*`、`openspec/specs/rbac-knowledge/spec.md`、`product-blueprints/agent-rbac.yaml`（仅 links.changes + version 66 + history v66）、`docs/rbac-service-onboarding.md`（§6.5 故事证据载体说明）、`docs/tide/sprints/sprint-1798513213040/pkt-033-change-summary/instance.json`。
- 代码：无运行时改动；仅验收脚本 `scripts/rbac-knowledge-acceptance.mjs` 的 `callProxy` 增加转发前瞬时 503 `RBAC_UNAVAILABLE` 有限重试，`test/rbac-knowledge-enforce.test.mjs` 补对应断言。
---
lane: fix
stories:
  - us-rbac-single-decision-point
---

# Change: agent-rbac-single-decision-point-evidence

## Why

`us-rbac-single-decision-point` 的统一裁决实现与验收判据已经落地在基线 `fc152f4841`（`2026-12-24-agent-rbac-decision-point` 与 sprint-20261229-032154/pkt-112 的补齐）：

- `lib/rbac-decision.js` 提供唯一纯函数裁决点 `evaluate()`（主体×动作×资源→allow/deny，deny 优先、未知动作 fail-closed、不缓存策略）与唯一决策记录构造器 `decisionRecord()`（固定 key 集：`at`、`principalKind`、`principalId`、`teamId`、`action`、`resource`、`verdict`、`decision`、`enforced`、`policyId`、`mode`、`reason`、`channel`、`requestId`）；
- `lib/rbac-directory.js` 的 `dirPolicy` / `fsResource` / `fsTreePattern` / `evaluateDirAccess` 把目录裁决路由到同一 `evaluate()`，并在拒绝理由里点名「目录声明 / 岗位声明收窄」；
- `lib/rbac-toolface.js` 的 `evaluateToolCall` 把装包组门与生效工具面拒绝也产出统一 `decision`，`lib/rbac-mcp-adapter.js` 的工具调用走同一 `evaluate()` + `decisionRecord()`；
- `lib/rbac-acp-gate.js` 的 `createAcpChatRbac` 目录裁决走 `evaluateDirAccess` 并落同 schema 决策记录，`lib/rbac-business-api.js` 的 `createFacetAuthzClient` 业务动作走 `POST /api/rbac/authorize` 同一裁决；
- `facet/rbac-routes.js` 的 `POST /api/rbac/dir-check` 与 `POST /api/rbac/toolface`（带 `tool`）把每次判定用 `decisionRecord()` 落同一 `rbac_decisions` 记录面，`GET /api/rbac/decisions` 同一响应可读。

判据也已存在：`test/rbac-single-decision-point.test.mjs`（6 条自包含单测，含 A1/A2 与真 Express loopback 的 `dir-check`/`toolface` 同记录面校验）与 `scripts/test-rbac-single-decision-point.mjs`（真 PostgreSQL 独立临时 schema + 真 Express loopback + 真 ACP 子进程真写盘 + 真 MCP adapter + `createFacetAuthzClient` 的 A1/A2 探针）。

但蓝图故事 `us-rbac-single-decision-point` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，两条验收场景没有声明到任何可判的 change 上，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）因而持续把它列为 story gap，证据链无法闭合。

本 change 只补故事证据载体与可复跑验收声明：不改已经生效的统一裁决与同 schema 留痕行为，不改故事正文与 `status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-single-decision-point` — 作为 r-owner，agent 调工具、读写目录、调业务 API 时，权限都由同一处判定，并留下同 schema 的决策记录，以便「谁在什么资源上被拒过」只有一个答案，不用在五处各查各的。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-single-decision-point` 故事上登记 `links.changes: [agent-rbac-single-decision-point-evidence]`（`status: ready` 保持不变），蓝图 `version: 58 → 59` 并追加 `history` v59。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把蓝图两条验收场景 `A1`、`A2` 绑定到自包含判据命令 `node --test test/rbac-single-decision-point.test.mjs`（纯函数 + 真 Express loopback，不依赖外部数据库/服务，任何 gate 环境可执行）。
- 新增 `specs/agent-rbac-single-decision-point/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-single-decision-point/spec.md`，锁住 A1/A2 的统一裁决点、同 schema 决策记录口径、自包含判据与真 PostgreSQL 探针的复跑要求。
- 补全 `docs/tide/sprints/sprint-20261229-070653/pkt-024-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。
- 记录本轮真实验证结果：
  - `node --test test/rbac-single-decision-point.test.mjs` → `tests 6 / pass 6 / fail 0 / skipped 0`；
  - `node --test test/rbac-single-decision-point.test.mjs test/rbac-decision.test.mjs test/rbac-directory.test.mjs test/rbac-local-directory.test.mjs test/rbac-business-api.test.mjs test/rbac-authorize-identity.test.mjs` → `tests 35 / pass 35 / fail 0 / skipped 0`；
  - `node scripts/test-rbac-single-decision-point.mjs --all`（本机 PostgreSQL 127.0.0.1:5432/tide，独立临时 schema，跑完 DROP）→ `us-rbac-single-decision-point A1 PASS ...`、`us-rbac-single-decision-point A2 PASS ...`（退出码 0）。

## 判据口径

- A1：岗位 `legal:clerk` 声明可调工具 `T=legal-mcp.search`（`tool:legal-mcp.search` call allow）与可改目录 `D`（`rw` 目录策略）；同岗位调 T 放行（`allowed=true`、`verdict=allow`）、真写 D 落盘放行（文件内容写入成功）；另一岗位 `other:viewer`（未声明）调 T 被拒（`allowed=false`、`verdict=default-deny`）；业务动作经 `POST /api/rbac/authorize` 裁决也落同一记录面。4 条判定从 `GET /api/rbac/decisions` 同一响应读出，key 集与 `decisionRecord()` 完全一致，均含非空的 `principal`、`action`、`resource`、`verdict`、`reason`（`channel` 区分 `mcp` / `acp-fs` / `business-api:erp-ledger`）。
- A2：撤销岗位工具声明（`DELETE /api/rbac/policies/role-tool`，保留团队工具声明与岗位目录声明）后，同一岗位再次调 T 被拒（`allowed=false`、`verdict=deny`，理由点名「岗位声明收窄」）；目录面行为不变——同一岗位真写 D 仍放行落盘；两条判定同 schema 落同一决策记录面（`rows=2`、`schema=EQUAL`）。
- 自包含判据：`node --test test/rbac-single-decision-point.test.mjs`（6 条，含 A1/A2、工具面/组门拒绝同 schema、ACP 目录闸门记录与 context 条件透传、MCP+目录同 store 同 schema、`POST /api/rbac/dir-check` 与 `/api/rbac/toolface` 同记录面）。
- 真 PG 本机实测：`node scripts/test-rbac-single-decision-point.mjs --all` → `A1 PASS skill=clerk-bot tool=allow dir=allow outsider=default-deny biz=deny rows=4 schema=EQUAL`、`A2 PASS role-tool revoked; tool=deny (岗位声明收窄：岗位 clerk 的声明未覆盖 call tool:legal-mcp.search) dir=allow file=written rows=2 schema=EQUAL`（2026-12-29，临时 schema 已 DROP）。缺 PG 配置时探针具名 FAIL 且非零退出（需本地 `FACET_PG_URI` / `TIDE_PG_*` 与 `pg`/`express` 依赖）。

## Non-goals

- 不改 `lib/rbac-decision.js`、`lib/rbac-directory.js`、`lib/rbac-toolface.js`、`lib/rbac-acp-gate.js`、`lib/rbac-mcp-adapter.js`、`lib/rbac-business-api.js` 的运行时裁决语义；
- 不改 `facet/rbac-routes.js` 的 `/api/rbac/dir-check`、`/api/rbac/toolface`、`/api/rbac/decisions` 与 `facet/acp-chat.js` 目录闸接线行为；
- 不改 `product-blueprints/*.yaml` 中故事正文与 `status: ready`，不改历史归档 change；
- 不在本轮重发生产或跑集群端到端。

## Impact

- 文档/规格：`product-blueprints/agent-rbac.yaml`（links + version 59 + history v59）、`openspec/changes/agent-rbac-single-decision-point-evidence/*`、`openspec/specs/agent-rbac-single-decision-point/spec.md`、`docs/tide/sprints/sprint-20261229-070653/pkt-024-change-summary/instance.json`。
- 测试：复用 `test/rbac-single-decision-point.test.mjs`、`scripts/test-rbac-single-decision-point.mjs`（既有判据，不新增依赖、不改运行时实现）。
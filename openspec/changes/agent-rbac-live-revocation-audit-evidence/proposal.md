lane: fix
stories:
  - us-rbac-live-revocation-audit
---

# Change: agent-rbac-live-revocation-audit-evidence

## Why

`us-rbac-live-revocation-audit` 的实现与验收判据已经落地在基线 `1f8035da0d`：`lib/rbac-decision.js` 的纯函数裁决点不缓存策略（已撤销策略不再命中）；`facet/rbac-routes.js` 的 `createRbacStore` 每次请求现查 `rbac_policies WHERE revoked_at IS NULL`，`DELETE /api/rbac/policies/:id` 做软撤销（`revoked_at` + `revoked_by`），`rbacMiddleware` 逐写请求裁决并旁路落 `rbac_decisions`；`GET /api/rbac/decisions` 支持按主体（`agent:<id>` / `user:<email>` 前缀消歧与裸 id 不限 kind）与时间窗（`since` / `until`）参数化检索，按 `at DESC, id DESC` 稳定排序并回传 `requestId`，非法时间 400、无记录空数组。判据也已存在：`test/rbac-runtime.test.mjs` 的 4 条自包含单测（过滤参数解析与 400、空态、`listDecisions` SQL/排序/limit/`requestId`、A1 授权→撤销→下一请求 403→决策两条相反判定）与 `scripts/test-rbac-live-revocation-audit.mjs`（真 PostgreSQL 临时 schema + 真 Express loopback HTTP 的 A1/A2 探针）。

但蓝图故事 `us-rbac-live-revocation-audit` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，两条验收场景没有声明到任何可判的 change 上，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）因而持续把它列为 story gap，证据链无法闭合。

本 change 只补故事证据载体与可复跑验收声明：不改已经生效的撤销/裁决/决策读面行为，不改故事正文与 `status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-live-revocation-audit` — 作为 r-owner，撤销一个主体的授权后，它的下一请求立刻被拒（不重新登录）；任何一次 allow/deny 都能按主体与时间检索，权限收回不是等下次登录碰运气，审计不靠翻五处日志拼图。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-live-revocation-audit` 故事上登记 `links.changes: [agent-rbac-live-revocation-audit-evidence]`（`status: ready` 保持不变），蓝图 `version: 55 → 56` 并追加 `history` v56。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把蓝图两条验收场景 `A1`、`A2` 绑定到自包含判据命令 `node --test test/rbac-runtime.test.mjs`（覆盖过滤参数解析、非法时间 400、空态、`listDecisions` 参数化 SQL/排序/limit/`requestId` 与 A1 全流程，不依赖外部数据库/服务，任何 gate 环境可执行）。
- 新增 `specs/agent-rbac-live-revocation-audit/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-live-revocation-audit/spec.md`，锁住 A1/A2 的裁决与检索口径、自包含判据与真 PostgreSQL 探针的复跑要求。
- 补全 `docs/tide/sprints/sprint-20261229-061321/pkt-040-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。
- 记录本轮真实验证结果：
  - `node --test test/rbac-runtime.test.mjs` → `tests 12 / pass 12 / fail 0`；
  - `node --test test/rbac-decision.test.mjs` → `tests 11 / pass 11 / fail 0`；
  - `node scripts/test-rbac-live-revocation-audit.mjs --all`（本机 PostgreSQL 127.0.0.1:5432/tide，独立临时 schema，跑完 DROP）→ `PASS us-rbac-live-revocation-audit A1`、`PASS us-rbac-live-revocation-audit A2`，末行 `RBAC_LIVE_REVOCATION_AUDIT pass (2/2)`。

## 判据口径

- A1：owner 建 `agent S` 的 `api:packs/publish` + `[create]` + `allow` + `enforce` 策略；`S` 用同一张签名凭证（`x-rbac-identity`）`POST /api/packs` 得 200、`x-rbac-verdict=allow` 且触达 handler；`DELETE /api/rbac/policies/:id` 得 200 且带 `revokedAt`；**同一张凭证**（不重签、不重登）再调 `POST /api/packs` 得 403 `RBAC_DENIED` / `verdict=default-deny` / `policyId=null` 且未触达 handler；按主体过滤读 `GET /api/rbac/decisions?principal=S`（及 `agent:S`）按时间倒序读到最新 `decision=false, verdict=default-deny` 与上一条 `decision=true, verdict=allow, policyId=<id>`。
- A2：空表/无记录主体返回 `{ok:true, decisions:[], count:0}` 不伪造；按主体过滤只返回该主体的 allow/deny 条目，字段含 `at`/`principalKind`/`principalId`/`action`/`resource`/`verdict`/`decision`/`reason`/`channel`/`requestId`；`agent:<id>` 与 `user:<email>` 前缀消歧、裸 id 不限 kind、不混入别的主体；`since`/`until` 时间窗可检索、非法时间 400。
- 自包含判据：`node --test test/rbac-runtime.test.mjs`。
- 真 PG 本机实测：`node scripts/test-rbac-live-revocation-audit.mjs --all` → `PASS us-rbac-live-revocation-audit A1` + `PASS ... A2` + 末行 `RBAC_LIVE_REVOCATION_AUDIT pass (2/2)`（2026-12-29，临时 schema 已 DROP）。缺 PG 配置时探针具名报红非零退出（需本地 `FACET_PG_URI` / `TIDE_PG_*` 与 `pg`/`express` 依赖）。

## Non-goals

- 不改 `lib/rbac-decision.js` 的判序与语义（deny 优先、未知 action fail-closed、不缓存策略）；
- 不改 `facet/rbac-routes.js` 的裁决/撤销/决策读面运行时行为，不改 `rbacMiddleware` 拦截口径与 `#/rbac` 前端界面；
- 不改 `product-blueprints/*.yaml` 中故事正文与 `status: ready`，不改历史归档 change；
- 不在本轮重发生产或跑浏览器端 `#/rbac` 检查。

## Impact

- 文档/规格：`product-blueprints/agent-rbac.yaml`（links + version 56 + history v56）、`openspec/changes/agent-rbac-live-revocation-audit-evidence/*`、`openspec/specs/agent-rbac-live-revocation-audit/spec.md`、`docs/tide/sprints/sprint-20261229-061321/pkt-040-change-summary/instance.json`。
- 测试：复用 `test/rbac-runtime.test.mjs`、`test/rbac-decision.test.mjs`、`scripts/test-rbac-live-revocation-audit.mjs`（既有判据，不新增依赖、不改运行时实现）。
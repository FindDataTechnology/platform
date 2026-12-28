# Delta for agent-rbac-live-revocation-audit

## Purpose

锁定 agent-rbac 故事 `us-rbac-live-revocation-audit` 的验收口径：撤销主体授权后同一会话/令牌的下一请求必须立即被拒（策略每次请求现查、不缓存、软撤销），以及决策记录面按主体与时间检索、字段完整、跨主体隔离、空态不伪造。作为该故事的声明与执行证据口径。

## ADDED Requirements

### Requirement: 撤销授权后下一请求即被拒（同一会话与令牌，不重新登录）

facet 统一 RBAC 裁决面（`facet/rbac-routes.js` 的 `createRbacStore` + `rbacMiddleware` + `DELETE /api/rbac/policies/:id`）SHALL 在主体 S 持有命中其请求的 `allow` 策略时放行该写请求；owner 撤销该策略（软撤销，`revoked_at` 落库）后，S 用同一张签名身份凭证（`x-rbac-identity`，不重签、不重新登录）发出的下一次请求 MUST 立即被拒：HTTP 403、`code=RBAC_DENIED`、`verdict=default-deny`、`policyId=null`，且 MUST NOT 触达业务处理器。策略读面 MUST 每次请求现查 `rbac_policies`（`revoked_at IS NULL`），不得在进程内缓存策略。

#### Scenario: A1 授权 → 成功调用 → 撤销 → 同一凭证再调被拒
- **GIVEN** owner 会话已为 `agent S` 建成一条 `resource=api:packs/publish, actions=[create], effect=allow, mode=enforce` 的策略，S 持有一张签名身份凭证
- **WHEN** S 用该凭证 `POST /api/packs` 成功一次（200，`x-rbac-verdict=allow`，触达 handler）后，owner `DELETE /api/rbac/policies/:id` 撤销，再由 S 用同一张凭证 `POST /api/packs`
- **THEN** 第一次 200 且回 `x-rbac-verdict: allow`；撤销 200 且响应带 `revokedAt`；第二次 403 `RBAC_DENIED`/`default-deny`/`policyId=null` 且未触达 handler；按主体过滤读 `GET /api/rbac/decisions?principal=S`（及 `agent:S`）能按时间倒序读到 revoke 前后两条相反判定（newest: `decision=false, verdict=default-deny`；older: `decision=true, verdict=allow, policyId=<id>`）

### Requirement: 决策记录按主体与时间检索，字段完整，空态不伪造

`GET /api/rbac/decisions` SHALL 返回每条判定的完整字段（`at`、`principalKind`、`principalId`、`action`、`resource`、`verdict`、`decision`、`reason`、`channel`、`requestId`），并按 `at DESC, id DESC` 稳定倒序。`principal` 过滤 MUST 同时支持裸 id（email / agent id，只按 `principal_id` 匹配）与带 kind 前缀（`agent:<id>` / `user:<email>`，另按 `principal_kind` 消歧），且 MUST NOT 混入其他主体。`since` / `until` SHALL 支持 ISO 时间窗，非法值 MUST 返回 400。无记录或空表 MUST 返回 `{ok:true, decisions:[], count:0}`，MUST NOT 伪造条目。

#### Scenario: A2 按主体过滤返回全部 allow/deny；跨主体隔离；空态为空数组
- **GIVEN** 同一套真 PG + 真 HTTP 栈（独立临时 schema）：S 有 allow+deny 两条记录，另一个 agent 有一条 deny 记录，人类 owner 有一条 allow 记录
- **WHEN** 依次请求 `GET /api/rbac/decisions?principal=S`、`?principal=agent:S`、`?principal=<other>`、`?principal=owner@local`、`?principal=user:owner@local`、带 `since`/`until` 的时间窗、无记录主体与空表
- **THEN** S 恰返回 2 条（拒绝在前、放行在后，字段齐全、按时间倒序、全部是 S 的 agent 行）；`agent:S` 与 `S` 同结果；other 只 1 条；裸 email 与 `user:email` 只命中 user 行且结果一致；`since=过去` 命中、`until=过去` 为 0 条、非法时间 400；无记录主体与空表均 `count=0` 且 `decisions=[]`

### Requirement: 自包含单测作为场景判据

`test/rbac-runtime.test.mjs` SHALL 以 `node --test` 直接执行并覆盖 A1/A2（过滤参数解析、非法时间 400、空态、`listDecisions` 参数化 SQL/排序/limit/`requestId`、授权→撤销→下一请求 403→决策两条相反判定），不依赖外部数据库/服务，作为 `acceptance.yaml` 两条 `command-succeeds` 声明的判据命令。

#### Scenario: 自包含判据命令通过
- **WHEN** 运行 `node --test test/rbac-runtime.test.mjs`
- **THEN** `tests 12 / pass 12 / fail 0`，任一断言不成立时非零退出

### Requirement: 真 PostgreSQL 探针可复跑并在缺配置时报红

`scripts/test-rbac-live-revocation-audit.mjs` SHALL 在 PostgreSQL 独立临时 schema（跑完 DROP）上启动真 `registerRbacRoutes` + `rbacMiddleware` + `createRbacStore` + 真 Express loopback HTTP 执行 A1 / A2，接受 `--story us-rbac-live-revocation-audit --scenario A1|A2` 或 `--all`；PG 连接串取 `FACET_PG_URI` / `RBAC_AUDIT_PG_URI` 或本机 `TIDE_PG_HOST/USER/DATABASE/PORT`，缺配置时 MUST 具名报红（非零退出）而非放绿。

#### Scenario: 真 PG 探针输出 PASS A1/A2
- **WHEN** 在有 PostgreSQL 的环境运行 `node scripts/test-rbac-live-revocation-audit.mjs --story us-rbac-live-revocation-audit --scenario A1`（及 A2、或 `--all`）
- **THEN** 输出 `PASS us-rbac-live-revocation-audit A1|A2` 且末行 `RBAC_LIVE_REVOCATION_AUDIT pass`；任一断言不成立或缺少 PG 配置时带具名 fail 非零退出
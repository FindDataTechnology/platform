# rbac-entry-identity Specification

## Purpose
让可信入口在完成身份认证后，通过受控接口为 agent/service 主体签发短时效 `rbac1.…` 身份凭证，并让下游 Facet/Platform 在严格模式下只接受合法凭证、拒绝裸身份头，同时把严格模式 posture 暴露给运维确认。

## Requirements

### Requirement: Controlled entry identity issuance

系统 SHALL 提供一个受控签票接口：只有已授权的人类管理员/owner 或已持有合法 RBAC 凭证的调用者，才能为指定的 agent/service 主体签发短时效 `rbac1.…` 身份凭证；签发必须限制 TTL 上限与 audience，并在 `rbac_decisions` 留下审计记录。匿名调用、伪造或缺失凭证的调用、超出上限的 TTL MUST 被拒绝且不产生可用凭证。

#### Scenario: Authorized caller mints a short-lived agent token

- **GIVEN** Facet 已配置 `RBAC_IDENTITY_SECRET`，且存在一个已登录 owner 会话（或已有合法签票凭证的可信调用者）
- **WHEN** 调用 `POST /api/rbac/identity/sign`，请求主体为 `{kind:"agent", id:"entry-agent", roleId:"viewer"}`、TTL 不超过上限
- **THEN** 返回 200，响应包含 `token`（`rbac1.` 前缀）与 `expiresAt`，且 `GET /api/rbac/decisions` 可查到本次签发裁决记录

#### Scenario: Unauthorized or over-long issuance is rejected

- **GIVEN** 未携带任何认证的匿名请求，或请求的 TTL 超过 `RBAC_IDENTITY_LIMITS.MAX_TTL_SEC`
- **WHEN** 调用 `POST /api/rbac/identity/sign`
- **THEN** 匿名调用返回 401，超长 TTL 返回 400 且不返回可用 token

### Requirement: Strict identity enforcement at entry faces

当入口/服务设置 `RBAC_IDENTITY_REQUIRE=1` 时，目标 Facet/Platform 入口面 SHALL 要求 agent/service 请求携带合法 `rbac1.…` 凭证（`x-rbac-identity` 或 `Authorization: Bearer`）；缺失凭证或伪造签名 MUST 返回 401 `RBAC_IDENTITY_REQUIRED` 或 `RBAC_IDENTITY_INVALID`。人类登录会话 MUST 仍按既有登录鉴权放行，不因严格模式被误伤。

#### Scenario: Unsigned or forged identity headers are rejected in strict mode

- **GIVEN** Facet 以 `RBAC_IDENTITY_REQUIRE=1` 与配置好的 `RBAC_IDENTITY_SECRET` 启动
- **WHEN** 请求只带裸 `x-facet-agent-id: entry-agent`，或带伪造/过期的 `x-rbac-identity`
- **THEN** 写路由/授权面返回 401，错误码为 `RBAC_IDENTITY_REQUIRED` 或 `RBAC_IDENTITY_INVALID`，业务 handler 不被执行

#### Scenario: Entry-minted token is accepted while human sessions still work

- **GIVEN** 使用上一条签票结果得到的 `x-rbac-identity`，以及一个已登录的人类会话
- **WHEN** 分别调用受保护写路由/授权面
- **THEN** 合法 token 被验签通过并进入 RBAC 裁决（默认 deny 时返回 403 `RBAC_DENIED` 而非 401），人类会话按既有鉴权正常通过

### Requirement: Observable identity posture

RBAC 控制面 SHALL 在只读设置/目录接口暴露当前身份验签 posture：`configured`、`require`、`expectedAudience`，但 MUST NOT 返回密钥或可伪造凭证的材料。

#### Scenario: Operator can confirm strict mode is active

- **GIVEN** 进程环境设置 `RBAC_IDENTITY_REQUIRE=1` 且配置了密钥
- **WHEN** 管理员登录后调用 `GET /api/rbac/settings`
- **THEN** 响应包含 `identity.configured=true`、`identity.require=true`、`identity.expectedAudience`（如已配置），响应中不出现 `RBAC_IDENTITY_SECRET` 的值

### Requirement: 生产严格身份模式的裁决面与审计实证

生产入口 SHALL 在严格身份模式下拒绝裸身份头与伪造票，对未授权主体按 default-deny 裁决并把签票与 default-deny 裁决写入 `rbac_decisions` 审计。生产实证记录在 `docs/rbac-service-onboarding.md` §6.27–§6.28 与蓝图 history，生产密钥不落文档。

#### Scenario: 复跑严格身份模式契约与真实进程验收
- **GIVEN** 仓库内 `facet/rbac-routes.js`、`scripts/rbac-entry-identity-check.mjs`、`test/rbac-entry-identity-routes.test.mjs`、`test/rbac-entry-identity-check.test.mjs` 与本地严格模式 Facet 真实进程（`RBAC_IDENTITY_REQUIRE=1`）
- **WHEN** 运行 `node --test test/rbac-entry-identity-routes.test.mjs test/rbac-entry-identity-check.test.mjs`
- **THEN** 路由测试 6/6 pass、真实进程检查 `ENTRY_IDENTITY_CHECK ok=13 fail=0 total=13`：签票 200；裸头 401 `RBAC_IDENTITY_INVALID` / `reasonCode=RBAC_IDENTITY_REQUIRED`；伪造票 401 `reasonCode=BAD_SIGNATURE`；合法短票 authorize 未授权资源 200 `default-deny`；写路由 `POST /api/mypacks` 403 `RBAC_DENIED`；`rbac_decisions` 落 `identity:rbac` allow（`channel=rbac-entry-issuer`）、`/api/mypacks` create default-deny（`channel=facet-api`）、`api:prod-rbac-probe/read` read default-deny（`channel=business-api`）三类 row（生产镜像 `facet:facet-c4522e1` / `platform:sha-c4522e1` 的同类实证见 §6.27）

### Requirement: token-only 只读控制面不再挂起

`facet/rbac-routes.js` 的 `requireUser` MUST 对仅有合法 `rbac1.…` 短票、无人类登录会话的主体返回真值（`return user ?? true`），使严格模式下 `GET /api/rbac/settings|catalog|policies` 正常响应而不再挂起；`test/rbac-entry-identity-routes.test.mjs` SHALL 保留严格模式合法 token 读 settings 的回归断言。

#### Scenario: 严格模式合法 token 读 settings 返回 200
- **GIVEN** `facet/rbac-routes.js` 的 `requireUser` 修复（提交 `cbd74628f9`）与 `test/rbac-entry-identity-routes.test.mjs`
- **WHEN** 运行 `node --test test/rbac-entry-identity-routes.test.mjs`
- **THEN** 6/6 pass；严格模式下合法 token 调 `GET /api/rbac/settings` 返回 200 且 `identity.require=true`；修复已随快照 `744546d`（`facet:facet-744546d`）上生产，Pod 内 GET settings/catalog/policies 均 200 且不再挂起

### Requirement: 策略播种 CLI 幂等与角色模板裁决契约

`scripts/rbac-policy-seed.mjs` SHALL 通过 `POST /api/rbac/identity/sign` 用 `RBAC_ENTRY_ISSUER_TOKEN` 换 admin 短票并按 `rbac-onboarding plan --service <svc>` 幂等补齐缺失策略；契约测试 SHALL 锁定 acp-chat 与 facet-host 的角色模板裁决口径。

#### Scenario: 复跑播种幂等测试与角色模板契约
- **GIVEN** `scripts/rbac-policy-seed.mjs`、`scripts/rbac-onboarding.mjs`、`test/rbac-policy-seed.test.mjs`、`test/rbac-entry-identity-live.test.mjs` 与当前 `rbac/services/acp-chat.json` / `rbac/services/facet-host.json`
- **WHEN** 运行 `node --test test/rbac-policy-seed.test.mjs test/rbac-entry-identity-live.test.mjs`
- **THEN** 2/2 pass：播种 stub 首次 added=124 present=1、二次 added=0 present=125（当前 acp-chat 清单 125 条模板）；acp-chat viewer 读 `api:acp-chat/harnesses-list` allow、写 `api:acp-chat/rule-publish` 无 allow（default-deny），coder 写 `api:acp-chat/file-write` allow、写 `api:acp-chat/rule-publish` 无 allow；facet-host viewer 读 `api:facet-host/acp-chat-files` allow，operator 写 `api:facet-host/zhiyu-im-bridge-bots-bot-id-room-put` allow 且 viewer 同写无 allow；生产当次计数（acp-chat 113 + facet-host 1626 = 1739 条，2026-12-26）记录在 §6.28 与蓝图 history，不随清单扩增重写

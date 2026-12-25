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

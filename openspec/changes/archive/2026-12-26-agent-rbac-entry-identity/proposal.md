---
lane: deep
stories:
  - us-rbac-trusted-identity-replay
  - us-rbac-runtime-image-assets
---

# Proposal: agent-rbac-entry-identity

## Why

RBAC 规则层已经有 `rbac1.…` 短期签名凭证、验签与 `RBAC_IDENTITY_REQUIRE=1` 开关，但**入口签发方**还没有真正接上：当前没有受控的签票接口，严格模式也没有可复验的入口 posture 与端到端实证；生产仍靠内部 `x-facet-agent-id` / `x-fleet-*` 信任边界，公网/多租户入口无法安全切严格模式。同时，最新 JSON/清单治理资产（Dockerfile `rbac/` 拷贝、`acp-chat` enforce）只进了主干，尚未随下一次镜像发布到生产并在 Pod 内复检。

- **benchmark / frontier**：业界最强做法是网关/平台先完成一次身份认证，再由可信签发方 mint 短时效 workload identity token（OIDC / SPIFFE 思路），下游只验签不信任裸身份头。
- **gap**：我们已有纯函数签验（`lib/rbac-identity.js`）与准入闸，但缺「谁有权签、签什么、怎样审计」的入口层实现；`RBAC_IDENTITY_REQUIRE=1` 只在单测/局部验证，生产镜像内也无法复跑 `rbac-onboarding check`。
- **lead_criterion**：以真实进程实证——入口签出的短票调 `/api/rbac/authorize` 与宿主写路由得到 `allow`，同一请求去掉票或伪造裸 `x-facet-agent-id` 在严格模式下得到 `401 RBAC_IDENTITY_REQUIRED/INVALID`；人类登录会话不受影响；生产 Pod 内 `rbac-onboarding check` 可复跑且 `platform`/`facet` 双端健康。
- **为什么现在**：用户要拿这套规则重整所有领域基础设施；没有可信入口签发，所谓严格模式只能停在开关和文档上。推进 `us-rbac-trusted-identity-replay`，并让 `us-rbac-runtime-image-assets` 的验证闭环完整。

**非目标**：

- 不自研 IdP / 不改 Logto 登录体系；
- 不把每个业务服务都改成自己验 OIDC token；仍是入口签票、统一裁决点验签；
- 不在本轮重做 `facet-host` 656 条宿主路由，只把宿主运行档的口径与生产复检写清；
- 不把「新发/改 tag」当作完成判据，完成以生产 Pod 内与公网实证为准。

## Stories

- `us-rbac-trusted-identity-replay`：入口签票（受控签发 + 审计）+ 严格模式（缺/坏票 401、裸身份头拒绝、人类会话不误伤）在真实 Facet/Platform 进程上由红转绿。
- `us-rbac-runtime-image-assets`：最新主干随下一次发布进入生产镜像，Pod 内可直接运行 rbac-onboarding check 与 domains 子命令，并完成 platform/facet 公网 200/401 实证。

## What Changes

1. **受控入口签发模块**：新增 `lib/rbac-entry-issuer.js`，用现有 `signIdentity` 为已认证入口主体（agent/service）签发 `rbac1.…` 短票；校验 principal、TTL 上限、audience，返回 `{token, expiresAt, principal}`并保留 fail-closed。
2. **Facet/Platform 签票面**：`facet/rbac-routes.js` 新增 `POST /api/rbac/identity/sign`（走 `requireAuthority`，非人类请求必须已有合法凭证，禁止匿名/裸头代签）；写 `rbac_decisions` 审计记录，响应带 `expiresAt` 与主体摘要。
3. **严格模式 posture 可观测**：`GET /api/rbac/settings`（或 `catalog`）暴露 `identity: { configured, require, expectedAudience }`，部署侧可确认 `RBAC_IDENTITY_REQUIRE=1` 是否生效，不泄露密钥。
4. **端到端严格模式验证**：新增本地脚本/测试，按 `RBAC_IDENTITY_REQUIRE=1` 启动真实 Facet，验证入口签发→signed token allow、无票 401、伪造裸 `x-facet-agent-id` 401、人类 session 仍可走；并接入文档复跑命令。
5. **生产交付闭环**：把包含 `Dockerfile` runtime `COPY /app/rbac` 与 `acp-chat` enforce 的最新主干按 `paas-release` 发布到生产，Pod 内运行 `rbac-onboarding check`/`domains`，双端 `api/health` 200、`api/rbac/*` 401 实证后记录 fix-log/特别处置/蓝图 history。

## Capabilities

### New Capabilities

- `rbac-entry-identity`: 入口签发 RBAC 短时效身份凭证、签票接口授权与审计、严格模式 posture 与拒绝语义。

### Modified Capabilities

（无既有 spec 的行为变更；本轮只新增入口签发能力并把已有身份验签接入真实入口流程。）

## Impact

- 代码：`lib/rbac-entry-issuer.js`（新增）、`facet/rbac-routes.js`、`lib/rbac-identity.js`（如需要补导出/配置）、相关测试与本地验证脚本。
- 运行面：Facet 控制面新增写接口 `POST /api/rbac/identity/sign`；严格模式需在入口与目标服务配置同一 `RBAC_IDENTITY_SECRET` 与 `RBAC_IDENTITY_REQUIRE=1`。
- 生产：下一次 `paas-release` 快照（含 Dockerfile `rbac/` 拷贝、`acp-chat` enforce）+ 部署清单/env 更新 + Pod 内复检。
- 兼容性：`RBAC_IDENTITY_REQUIRE` 默认仍为 0 兼容滚动；人类会话与既有控制面鉴权不变。
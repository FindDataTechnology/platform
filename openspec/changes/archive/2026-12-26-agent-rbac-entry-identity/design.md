# Design

## Context

See `proposal.md - Why`. Current building blocks: `lib/rbac-identity.js`（`signIdentity` / `verifyIdentityHeaders` / `identityConfigFromEnv`，读取 `RBAC_IDENTITY_SECRET`、`RBAC_IDENTITY_REQUIRE`、`RBAC_IDENTITY_AUDIENCE`）、`facet/rbac-routes.js`（`principalFromRequest` 已验签优先、`requireAuthority` 对缺失/非法凭证回 401、`rbac_decisions` 决策表、`/api/rbac/settings` 只读配置面）。缺口是「可信入口如何拿票」：目前只能离线跑 `scripts/rbac-identity.mjs sign`，没有入口签发面、审计与严格模式 posture。

约束：本机单一 PG 5432；Facet 是控制面，平台/网关/代理都调它做统一裁决；生产发布必须走 `paas-release`，不能在本地自证完成；`RBAC_IDENTITY_REQUIRE` 默认 0 以支持滚动切换，不能破坏人类登录会话。

## Goals / Non-Goals

**Goals:**
- 入口可信签发：`POST /api/rbac/identity/sign` 只允许 owner 人类会话或持有独立 `RBAC_ENTRY_ISSUER_TOKEN` 的网关调用；签发走现有 `signIdentity` 同一密钥与格式，带 TTL 上限、audience 与审计。
- 严格模式可观测与可复验：`/api/rbac/settings` 暴露 `identity.configured/require/expectedAudience`（不泄密钥）；本地真实进程脚本验证 signed allow、裸头 401、人类不受影响。
- 生产交付闭环：最新主干（含 Dockerfile `rbac/` 拷贝与 `acp-chat` enforce）按发布流程上生产并在 Pod 内复跑 `rbac-onboarding check`。

**Non-Goals:**
- 不做交互式 OIDC 登录页、不替换 Logto；网关自身如何认证用户不在本仓范围。
- 不实现密钥轮换/多密钥 KMS；本轮仍是共享 secret + 独立入口 bearer，轮换需后续独立 change（可先在文档写明）。
- 不改 `facet-host` 656 条宿主清单的逐条策略，只记录运行档不在本轮切换。

## Decisions

1. **入口用独立 `RBAC_ENTRY_ISSUER_TOKEN`，不复用 RBAC 凭证自签**
   - 理由：避免「agent 拿一张票再给自己/别人签票」的提权链；网关持独立 bearer，Facet 侧 timing-safe 比对。人类 owner 仍可直接在控制面签发用于调试。
   - 备选：允许 admin service token 签发——会把签票能力和普通业务凭证耦合，且本地测试/审计复杂，拒绝。

2. **签票接口落在 Facet 控制面 `/api/rbac/identity/sign`，而不是各产品线自建**
   - 理由：单一签发方、共享同一 `RBAC_IDENTITY_SECRET` 与审计表；平台、ERP、投研、coding 通过环境变量拿同一 secret 验签，不在各服务重造入口。
   - 备选：每个网关直接用 `scripts/rbac-identity.mjs sign` 离线签——不可审计、密钥扩散、不适合在线多租户；仅在本地/应急保留 CLI。

3. **签发策略：body 只收最小主体字段 + TTL 上限，服务端强制默认值与上限**
   - `ttlSec` 默认 900，上限取 `identityConfigFromEnv().maxTtlSec`（缺省 86400）；`audience` 默认环境配置；主体 `kind` 仅 `agent|service`（给人类签票无意义，人类走登录会话）。
   - 审计复用 `rbac_decisions`：action=`sign`、resource=`identity`、effect=`allow`，记录签发主体与 ttl，不记录 token 本体。

4. **严格模式 posture 放进 `/api/rbac/settings`，不新开路由**
   - 运维与验证脚本已有读面；只需追加 `identity` 对象，避免新增需登录的接口面。`/api/rbac/catalog` 面向 agent 读目录，不放密钥 posture。

5. **严格模式沿用现有验签 fail-closed，不新增拦截层**
   - 已有 `principalFromRequest` 对无效凭证标 `rbacIdentityError`、`requireAuthority` 回 401；本轮用真实进程脚本补齐 `RBAC_IDENTITY_REQUIRE=1` 下缺失/伪造/合法/人类四条判据，并修复暴露出的缺口。
   - 这样与 benchmark（网关认证 → 短票 → 下游统一验签裁决）一致，且比引入 OPA/SPIFFE sidecar 轻，符合现有单裁决点架构。

## Risks / Trade-offs

- [入口 bearer 泄漏即可代签] → 仅在网关/Facet 环境变量注入，不进代码仓库；签发 TTL 上限收紧；审计记录每次签发；后续 change 做轮换/多密钥。
- [严格模式误伤旧客户端/人类会话] → 默认 `RBAC_IDENTITY_REQUIRE=0`；分服务滚动开启；保留人类 session 按 `resolveUser` 放行，并在本地脚本显式验证。
- [共享 secret 轮换期间票失效] → 先双端配置新 secret 再切 require；文档写明滚动步骤，回滚只需关闭 require。
- [生产发布与并行提交冲突] → 发布前重新看 `origin/main` 最新提交；部署仓只推 GitHub origin 再 mirror gitee，不 force。

## Anti-goals（做错即失败）

- 让匿名调用或无 `RBAC_ENTRY_ISSUER_TOKEN` 的服务/agent 能签发任意主体凭证；
- 严格模式下接受裸 `x-facet-agent-id` / `x-fleet-*` 或伪造签名；
- 把密钥、签发 token 明文写进日志/接口响应/文档；
- 只跑单测或只进 main 就宣布完成（必须真实进程 + 生产 Pod/公网实证）；
- 把「新发/改 tag」当作完成前提或反复请示。

## Migration Plan

1. 先合入口签发与严格模式代码，默认 `RBAC_IDENTITY_REQUIRE=0` 部署；配置 `RBAC_IDENTITY_SECRET`（Facet + 需要严格验签的服务）与 `RBAC_ENTRY_ISSUER_TOKEN`（仅网关/签发调用方）。
2. 在测试/本地栈验证签发 → signed token allow → 裸头 401；生产先在非关键面开启 `RBAC_IDENTITY_REQUIRE=1`，观察 401/403 日志无人类误伤后再扩面。
3. 发布最新快照镜像（含 `rbac/` 资产与 `acp-chat` enforce），ArgoCD 同步后 Pod 内跑 `node scripts/rbac-onboarding.mjs check` 与 `domains`。
4. 回滚：关闭 `RBAC_IDENTITY_REQUIRE` 即回到兼容模式；镜像可回滚到 `platform:sha-28ab2aa` / `facet:facet-3371148`。

## Open Questions

（无会阻塞规格或任务拆解的问题；密钥轮换与网关自身接登录留待后续 change。）
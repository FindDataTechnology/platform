# Tasks

## 1. 入口签票能力

- [x] 1.1 新增入口签发模块 `lib/rbac-entry-issuer.js`（独立 bearer 校验、主体/TTL 上限、audience、审计字段），`node --test test/rbac-entry-issuer.test.mjs` 通过且导出契约可用
- [x] 1.2 在 `facet/rbac-routes.js` 增加 `POST /api/rbac/identity/sign`（owner 会话或 `RBAC_ENTRY_ISSUER_TOKEN`，写 `rbac_decisions`）并在 `GET /api/rbac/settings` 暴露 `identity.configured/require/expectedAudience`，更新 `docs/rbac-service-onboarding.md`，`test/rbac-entry-identity-routes.test.mjs` 等三套测试通过
- [x] 1.3 新增 `scripts/rbac-entry-identity-check.mjs` 真实进程验证 `RBAC_IDENTITY_REQUIRE=1`（签发→allow、无票/伪造 401、人类会话不受影响），脚本与 `test/rbac-entry-identity-check.test.mjs` 通过

## 2. 审核

- [x] 2.1 审核岗按 spec/design 对拍，RBAC 相关测试套件绿、spec 形状达标、`openspec validate agent-rbac-entry-identity --strict` 通过

## 3. 验证

- [x] 3.1 验证岗复跑 `openspec validate --strict`、入口签发真实进程脚本与 `rbac-onboarding check --service acp-chat`，只产证据不改代码

## 4. 生产发布复检（环境门）

- [x] 4.1 按 `paas-release` 把包含 `Dockerfile rbac/` 资产与 `acp-chat` enforce 的最新主干发布到生产，Pod 内复跑 `rbac-onboarding check`，确认 platform/facet 公网 health 200、`/api/rbac/*` 401（`cls: env-gated`，未发布时保持未勾）— 2026-12-26 已复检：platform sha-619a289 / facet facet-126f6db 四 Deployment 就绪，facet Pod 内 HAS_RBAC_ASSETS + RBAC_ONBOARDING_CHECK OK services=1 actions=40，公网 health 200、/api/rbac/* 401

## Workflow follow-up

- 合入后更新蓝图 `product-blueprints/agent-rbac.yaml` 对应 story/version 与 history，并按 `openspec archive` 归档本 change。
- 若后续要扩到网关自身登录态注入/密钥轮换，另立 change，不在本 change 夹带。
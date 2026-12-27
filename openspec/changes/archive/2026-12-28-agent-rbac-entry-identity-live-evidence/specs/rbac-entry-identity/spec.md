# Delta for rbac-entry-identity

## ADDED Requirements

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
---
lane: fix
stories:
  - us-rbac-entry-identity-live
---

# Change: agent-rbac-entry-identity-live-evidence

## Why

`us-rbac-entry-identity-live` 的实现与生产实证已经落地：生产 `platform-secrets` 配置 `RBAC_IDENTITY_SECRET` / `RBAC_IDENTITY_REQUIRE=1`、`facet-secrets` 配置 `RBAC_ENTRY_ISSUER_TOKEN`，镜像 `facet:facet-c4522e1` / `platform:sha-c4522e1` 完成签票 200、裸头 401 `RBAC_IDENTITY_REQUIRED`、伪造票 401 `BAD_SIGNATURE`、合法票 `authorize` 200 default-deny、写路由 403 `RBAC_DENIED` 与 `rbac_decisions` 三类审计 row；token-only 只读面挂起由 `facet/rbac-routes.js` `requireUser` 修复（`return user ?? true`，提交 `cbd74628f9`）随快照 `744546d` 上生产；`scripts/rbac-policy-seed.mjs` 按 `rbac-onboarding plan` 幂等播种 acp-chat / facet-host 角色策略。

但蓝图故事没有 `links.changes`，openspec 下也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap，三条 Given/When/Then 场景没有可复跑判据。既有真实进程检查也只覆盖 allow 路径，未把 A1 的 default-deny 裁决与 `rbac_decisions` 三类审计 row 纳入断言；A3 引用的角色模板裁决口径也没有契约测试。

本 change 只补故事证据载体、可复跑判据与契约断言，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-entry-identity-live` — 生产入口严格身份模式启用与 token-only 只读面修复（r-owner）。

## What Changes

1. 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-entry-identity-live` 故事上登记 `links.changes: [agent-rbac-entry-identity-live-evidence]`（`status: ready` 保持），并追加蓝图 history v42。
2. 新增 `acceptance.yaml`，以 `command-succeeds` 绑定三条场景：
   - A1 → `node --test test/rbac-entry-identity-routes.test.mjs test/rbac-entry-identity-check.test.mjs`
   - A2 → `node --test test/rbac-entry-identity-routes.test.mjs`
   - A3 → `node --test test/rbac-policy-seed.test.mjs test/rbac-entry-identity-live.test.mjs`
3. 强化 `scripts/rbac-entry-identity-check.mjs`（10 → 13 项）：补合法短票 `authorize` 未授权资源 200 default-deny、合法短票写路由 `/api/mypacks` default-deny 403 `RBAC_DENIED`、`rbac_decisions` 三类审计 row（`identity:rbac` allow / `api:prod-rbac-probe/read` read default-deny / `/api/mypacks` create default-deny）；`test/rbac-entry-identity-check.test.mjs` 同步断言 13/13。
4. 新增 `test/rbac-entry-identity-live.test.mjs`：锁住 `rbac-onboarding plan` 对 acp-chat 与 facet-host 的角色模板裁决口径（acp-chat viewer 读 `harnesses-list` allow、写 `rule-publish` 无 allow；coder 写 `file-write` allow、写 `rule-publish` 无 allow；facet-host viewer 读 `acp-chat-files` allow，operator 写 `zhiyu-im-bridge-bots-bot-id-room-put` allow 且 viewer 同写无 allow）。
5. 新增 `specs/rbac-entry-identity/spec.md` 规格增量并同步 `openspec/specs/rbac-entry-identity/spec.md`。

## 判据口径

- A1 生产事实（`facet:facet-c4522e1` / `platform:sha-c4522e1`、生产 secrets 配置、公网 curl、Pod 内 settings 与 `rbac_decisions` 审计）记录在 `docs/rbac-service-onboarding.md` §6.27–§6.28 与蓝图 history；生产密钥不落文档，本工作包也不重跑生产。可复跑判据用本地真实 Facet 进程（`RBAC_IDENTITY_REQUIRE=1` + 本地 PG）覆盖同一严格身份语义，并断言 default-deny 三类审计 row。
- A2 直接复跑 `test/rbac-entry-identity-routes.test.mjs`：6/6 pass（严格模式合法 token GET `/api/rbac/settings` 200 且 `identity.require=true`）。
- A3 复跑 `test/rbac-policy-seed.test.mjs`（1/1 pass，stub 幂等播种：当前 acp-chat 125 条模板，首次 added=124 present=1、二次 added=0 present=125）与 `test/rbac-entry-identity-live.test.mjs`（1/1 pass，角色模板裁决）。蓝图中的 113 + 1626 = 1739 是 2026-12-26 生产当时的策略计数，清单后续扩增见蓝图 history v36/v37/v41。

## Non-goals

- 不改 `facet/rbac-routes.js`、`lib/rbac-identity.js` 或任何 RBAC 运行时行为；
- 不改 `product-blueprints/agent-rbac.yaml` 的故事正文与 `status: ready`（verified 由 Tide 证据链判定）；
- 不改历史归档 change，不在本轮重新发布生产。

## Impact

- 文档：`product-blueprints/agent-rbac.yaml`、`openspec/changes/agent-rbac-entry-identity-live-evidence/*`、`openspec/specs/rbac-entry-identity/spec.md`。
- 测试：`scripts/rbac-entry-identity-check.mjs`、`test/rbac-entry-identity-check.test.mjs`、`test/rbac-entry-identity-live.test.mjs`。
---
lane: fix
stories:
  - us-rbac-pack-layering
---

# Change: agent-rbac-pack-layering-evidence

## Why

`us-rbac-pack-layering` 的实现与验收判据已经落地在基线 `1f8035da0d` 与 sprint-20261229-032154/pkt-084（提交 `5eb8c841d3`）：`lib/rbac-toolface.js` 提供 `normalizeToolPatterns` / `declaredToolFaceInputs` / `effectiveToolFace` / `requiredGroupsGate` / `evaluateToolCall`，把已安装 manifest 的 `pack.allowTools` 与 persona 资源声明（`{server:[leaf]}` 与扁平数组同一把尺，空声明是真实收窄 `[]`）接入生效工具面交集；`facet/rbac-routes.js` 的 `POST /api/rbac/toolface` 支持带 `packId`（可配 `agentId`）从已安装 pack 的 manifest 推导 pack/persona 两层并回显 `installed` 来源（未安装 `404 PACK_NOT_INSTALLED`、未知岗位 `404 AGENT_NOT_FOUND`、未注入读面 `503 PACK_STORE_UNAVAILABLE`，不静默放宽）；`facet/index.js` 向 `registerRbacRoutes` 注入 `getInstalledPack: (packId) => db.getInstalledPack(packId)`。判据也已存在：`test/rbac-pack-layering.test.mjs`（6 条自包含单测，含真 Express loopback 的 `/api/rbac/toolface` 推导与 404/503）与 `scripts/test-rbac-pack-layering.mjs`（真 SQLite `validatePackManifest` + `installPack` → 真 PostgreSQL 独立临时 schema + 真 Express loopback 的 A1/A2 探针）。

但蓝图故事 `us-rbac-pack-layering` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，两条验收场景没有声明到任何可判的 change 上，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）因而持续把它列为 story gap，证据链无法闭合。

本 change 只补故事证据载体与可复跑验收声明：不改已经生效的分层裁决与装包组门行为，不改故事正文与 `status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-pack-layering` — 作为 r-pack-author，在 pack/persona 里声明岗位所需资源，安装后由统一裁决执行，同时照旧受装包组门与 registry scope 约束；pack 作者有一套声明可写，但新层不放宽任何既有闸。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-pack-layering` 故事上登记 `links.changes: [agent-rbac-pack-layering-evidence]`（`status: ready` 保持不变），蓝图 `version: 56 → 57` 并追加 `history` v57。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把蓝图两条验收场景 `A1`、`A2` 绑定到自包含判据命令 `node --test test/rbac-pack-layering.test.mjs`（纯函数交集 + 真 Express loopback 路由，不依赖外部数据库/服务，任何 gate 环境可执行）。
- 新增 `specs/agent-rbac-pack-layering/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-pack-layering/spec.md`，锁住 A1/A2 的组门与交集口径、自包含判据与真 PostgreSQL 探针的复跑要求。
- 补全 `docs/tide/sprints/sprint-20261229-061321/pkt-056-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。
- 记录本轮真实验证结果：
  - `node --test test/rbac-pack-layering.test.mjs` → `tests 6 / pass 6 / fail 0 / skipped 0`；
  - `node --test test/rbac-pack-layering.test.mjs test/rbac-conditions.test.mjs test/rbac-runtime.test.mjs test/rbac-api-projection-routes.test.mjs test/rbac-role-inheritance.test.mjs` → `tests 39 / pass 39 / fail 0 / skipped 0`；
  - `node scripts/test-rbac-pack-layering.mjs --all`（本机 PostgreSQL 127.0.0.1:5432/tide，独立临时 schema，跑完 DROP；临时 SQLite 仅写临时 DB_PATH）→ `PASS us-rbac-pack-layering A1`、`PASS us-rbac-pack-layering A2`，末行 `RBAC_PACK_LAYERING pass (2/2)`。

## 判据口径

- A1：岗位声明 legal 工具面，但安装账号不属于 legal 组（市场条目 `legal-mcp` 的 `groups=[legal]` 来自真组映射）→ `installPack` 报告该 server `unavailable` 且理由点名 `requires group: legal`，不留 extension 行；即便团队授权 + 岗位声明 + pack 层都允许，「尝试调用」仍被装包组门拒（`stage=install-group`，理由点名装包组门）；去掉组门假设的对照调用放行（证明拒绝来自组门）；账号加入 legal 组后同一安装成功且 extension 行带 `requiredGroups=[legal]`，同一调用放行（`stage=null`，负例对照）。
- A2：某 pack 的 persona 声明了资源集合 → 安装到 workspace（`installPack` 落库 + 读回 `installed_packs` manifest）→ `POST /api/rbac/toolface {packId, agentId, tool}` 的生效工具面 = 既有声明（`pack.allowTools` × `persona.tools`）∩ 团队授权 ∩ 岗位声明，逐层均为生效面的超集（只收窄不放大）；只被部分层允许的 `legal-mcp.export` / `legal-mcp.admin` / `hr.directory` 缺席；manifest 对象形状 `{"legal-mcp":["search"]}` 声明与扁平数组同尺，不被当成未声明放宽；未安装 pack / 未知岗位 404。
- 自包含判据：`node --test test/rbac-pack-layering.test.mjs`。
- 真 PG 本机实测：`node scripts/test-rbac-pack-layering.mjs --all` → `PASS us-rbac-pack-layering A1` + `PASS us-rbac-pack-layering A2` + 末行 `RBAC_PACK_LAYERING pass (2/2)`（2026-12-29，临时 schema 已 DROP）。缺 PG 配置时探针具名报红非零退出（需本地 `FACET_PG_URI` / `TIDE_PG_*` 与 `pg`/`express` 依赖）。

## Non-goals

- 不改 `lib/rbac-toolface.js`、`facet/rbac-routes.js`、`facet/index.js` 的运行时行为；
- 不改 `pack-store.js` / `lib/pack-manifest.js` 的装包组门、manifest 校验与 registry scope 链路；
- 不改 `product-blueprints/*.yaml` 中故事正文与 `status: ready`，不改历史归档 change；
- 不在本轮重发生产或跑集群端到端。

## Impact

- 文档/规格：`product-blueprints/agent-rbac.yaml`（links + version 57 + history v57）、`openspec/changes/agent-rbac-pack-layering-evidence/*`、`openspec/specs/agent-rbac-pack-layering/spec.md`、`docs/tide/sprints/sprint-20261229-061321/pkt-056-change-summary/instance.json`。
- 测试：复用 `test/rbac-pack-layering.test.mjs`、`scripts/test-rbac-pack-layering.mjs`（既有判据，不新增依赖、不改运行时实现）。
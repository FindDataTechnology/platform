---
lane: fix
stories:
  - us-rbac-api-projection
---

# Change: agent-rbac-api-projection-evidence

## Why

`us-rbac-api-projection` 的实现与验收判据已经落地在基线 `6f31d2aa0c`：`lib/rbac-resource-catalog.js` 是资源 × 动作 × 入参 schema 的单一事实来源，`lib/rbac-projection.js` 提供 `projectHuman` / `projectAgent` / `projectViews` / `mcpToolsForPrincipal`，`facet/rbac-routes.js` 暴露 `GET /api/rbac/views`、`GET /api/rbac/mcp-tools`、`GET /api/rbac/catalog`，`#/rbac` 页面（`facet/web/src/RbacView.tsx`）支持条件 JSON 录入并在策略表与投影中显示条件标记。判据也已存在：`test/rbac-projection.test.mjs`（投影单测 A1–A6）、`test/rbac-api-projection-routes.test.mjs`（真 Express loopback 路由 A1–A4 + `#/rbac` 源码锚）与 `scripts/test-rbac-api-projection.mjs`（真 PostgreSQL 临时 schema + 真 Express HTTP 探针 A1–A4）。

但蓝图故事 `us-rbac-api-projection` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，四条验收场景没有声明到任何可判的 change 上，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）因而持续把它列为 story gap，证据链无法闭合。

本 change 只补故事证据载体与可复跑验收声明：不改已经生效的投影/路由/UI 行为，不改故事正文与 `status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-api-projection` — 作为 r-owner，同一份角色策略分别投影出「人的后台视图」与「Agent 的能力视图」：Agent 拿到的是一张贴着真实资源 × 动作的 API 清单（每条带 schema），MCP 工具只是这张清单的一层薄包装；改一次策略两边同时变。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-api-projection` 故事上登记 `links.changes: [agent-rbac-api-projection-evidence]`（`status: ready` 保持不变），蓝图 `version: 49 → 50` 并追加 `history` v50。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把蓝图四条验收场景 `A1`、`A2`、`A3`、`A4` 绑定到自包含判据命令 `node --test test/rbac-projection.test.mjs test/rbac-api-projection-routes.test.mjs`（覆盖投影单测与真实 Express loopback 路由测试，不依赖外部数据库/服务，任何 gate 环境可执行）。
- 新增 `specs/agent-rbac-api-projection/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-api-projection/spec.md`，锁住 A1–A4 的投影口径、策略热更新双视图一致、MCP 工具 schema 来源与换 server 形状不变、条件 allow 投影与 `#/rbac` 条件录入/标记，以及真 PostgreSQL 探针与自包含测试两条判据。
- 记录本轮真实验证结果：
  - `node --test test/rbac-projection.test.mjs test/rbac-api-projection-routes.test.mjs` → `tests 11 / pass 11 / fail 0`；
  - `FACET_PG_URI=postgresql://chengsishi@127.0.0.1:5432/postgres node scripts/test-rbac-api-projection.mjs --all` → `PASS us-rbac-api-projection A1|A2|A3|A4`，末行 `RBAC_API_PROJECTION pass`（真 PostgreSQL 临时 schema，跑完 DROP；真 Express loopback HTTP）。

## 判据口径

- A1：`projectAgent` / `GET /api/rbac/views?view=agent` 只返回主体被允许的 R × A，每条动作带来自资源动作定义的 schema；未授权资源不出现；人类视图保留全目录并标 `allowed=false`；未授权调用 `POST /api/rbac/authorize` 为 `default-deny`。
- A2：同 id 覆盖策略去掉一个动作后，下一次请求 Agent 视图即少掉该动作，人类视图同步收窄，两份视图（人类 allowed 面 vs Agent 能力面）逐条一致，MCP 工具清单同步收窄。
- A3：`GET /api/rbac/mcp-tools` 的 `name`/`inputSchema` 来自 `RESOURCE_CATALOG` 的资源动作定义，`?server=`/`serverName` 只改 `x-mcp-server`，不改对外能力形状；工具集等于能力视图里 `kind=tool`（或带 `toolName`）的资源 × 动作。
- A4：带 `conditions` 的 allow 在人类视图 / Agent 视图 / MCP 工具清单均不消失，标 `conditional=true`、verdict `conditional-allow` 并原样带出 `conditions`；MCP 工具带 `x-rbac-conditional` / `x-rbac-conditions`；无条件 deny 仍优先隐藏；非法条件保存面 400 且不落库；`#/rbac` 可录入条件 JSON 并在策略表（`条件：…`）与投影（`· 条件`）显示条件标记。
- 真 PostgreSQL 探针（`scripts/test-rbac-api-projection.mjs`）需 `FACET_PG_URI`，缺该变量时具名报红非零退出；它作为本轮更强实测证据执行，不作为无数据库 gate 环境的硬依赖。

## Non-goals

- 不改 `lib/rbac-projection.js`、`lib/rbac-resource-catalog.js`、`lib/rbac-decision.js`、`facet/rbac-routes.js`、`facet/web/src/RbacView.tsx` 的运行时行为；
- 不改其他 RBAC 故事、不改历史归档 change、不改 `us-rbac-api-projection` 的故事正文与 `status: ready`；
- 不在本轮重新发布生产或重跑浏览器端 `scripts/browser-check-rbac-conditions.mjs`（A4 的 `#/rbac` 部分由路由测试源码锚 + 既有浏览器脚本在位校验佐证）。

## Impact

- 文档/规格：`product-blueprints/agent-rbac.yaml`（links + version 50 + history v50）、`openspec/changes/agent-rbac-api-projection-evidence/*`、`openspec/specs/agent-rbac-api-projection/spec.md`、`docs/tide/sprints/sprint-20261228-131411/pkt-007-change-summary/instance.json`。
- 测试：复用 `test/rbac-projection.test.mjs`、`test/rbac-api-projection-routes.test.mjs`、`scripts/test-rbac-api-projection.mjs`（既有判据，不新增依赖）。
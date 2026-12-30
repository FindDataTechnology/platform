---
lane: fix
stories:
  - us-rbac-conditions-mcp
---

# Change: agent-rbac-conditions-mcp-evidence

## Why

`us-rbac-conditions-mcp`（条件策略与 MCP 执行面统一强制，规则层 v1）的实现与判据已经落在当前基线 `6d2433108d`：

- `lib/rbac-conditions.js`：属性/参数级条件校验（`validateConditions` / `validatePolicy`）与求值（`evaluateConditions`：非法运算符/路径拒收、缺上下文 allow 不命中、deny 按命中 fail-closed）；
- `lib/rbac-decision.js`：同一颗裁决点 `evaluate()` 统一处理条件与默认档；
- `lib/rbac-mcp-adapter.js` + `server/mcp-satellite-host.js`：MCP 共享卫星 host 注入统一 RBAC adapter，`tools/list` 只投影授权工具面、`tools/call` 转发前裁决并落 `channel=mcp` 决策记录，未识别主体/策略读面失败 fail-closed；
- `lib/team-rbac.js` + `server/routes/fleets.js`（建队模板四层权限项 `conditions` 交集后保留、团队 `rbac/authorize` 带 args 裁决、撤销即时生效）；
- `lib/rbac-runner-bridge.js` + `agent-runner/fleet-bridge.js`：Runner 侧共享 MCP satellite host 注入远端 RBAC adapter，`tools/call` 经 runner bearer 送回 `/api/runner-fleet/rbac/authorize`，按 `fleet_members.rbac` 裁决并落 `fleet_rbac_decisions`；`RUNNER_FLEET_RBAC=0` 可回滚；
- `scripts/test-rbac-conditions-mcp.mjs`：真 PostgreSQL + 真 Facet/团队路由 + 真 MCP 卫星 host 的 A1–A4 探针（4/4 PASS）。

但蓝图故事 `us-rbac-conditions-mcp` 的 `links.changes` 为空，也没有承载它的 change 与 `acceptance.yaml`，四条验收场景没有声明到任何可判的 change 上，实时缺口扫描（no-carrier 判定）持续把它列为 story gap，证据链无法闭合。

本 change 只补故事证据载体、可执行测试与可复跑验收声明：不改已经生效的运行时行为，不改故事正文与 `status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-conditions-mcp` — 作为 r-owner，同一颗裁决点支持属性/参数级条件（如金额上限、租户、路径），所有执行面（Facet HTTP、团队 API、ACP 文件闸、MCP tools/call）都带上下文走它；MCP 只投影工具面、调用前强制裁决，未识别主体或策略读面失败一律 fail-closed。

## What Changes

1. 补齐自包含验收测试（不依赖外部 PostgreSQL/线上服务）：
   - `test/rbac-conditions.test.mjs` 新增真 Facet HTTP loopback 用例（`registerRbacRoutes` + `rbacMiddleware` + 内存 store）：非法条件保存面 400 不落库、条件 allow 创建、满足 200 allow、超限/缺上下文 403 default-deny 且不触达 handler、`/api/rbac/authorize` 带/不带 args 的 allow/default-deny、撤销后下一请求即拒、决策记录 `channel=facet-api`；
   - `test/team-rbac-routes.test.mjs` 新增真团队路由用例：建队模板四层权限项带 `conditions` 编译后保留交集、`POST /api/fleets/:id/members/:mid/rbac/authorize` 带 args/context 200 allow / 越界与错误租户与缺上下文 403 default-deny、撤销权限后下一请求即拒；
   - `test/rbac-runner-bridge.test.mjs` 新增 `RUNNER_FLEET_RBAC=0` 回滚开关断言；`scripts/test-mcp-satellite-host-rbac.mjs` 加强为每条判定记录均 `channel=mcp`。
2. 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把四条验收场景 A1/A2/A3/A4 绑定到自包含判据命令。
3. 新增 `specs/agent-rbac-conditions-mcp/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-conditions-mcp/spec.md`，锁住 A1–A4 的条件裁决与执行面契约。
4. 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-conditions-mcp` 故事上登记 `links.changes: [agent-rbac-conditions-mcp-evidence]`（`status: ready` 保持不变），蓝图 `version: 67 → 68` 并追加 `history` v68。

## 判据口径

- A1：`node --test test/rbac-conditions.test.mjs` 覆盖纯函数与真 Facet HTTP 路由：条件 allow 满足（`args.amount <= 1000`）→ 200 allow / `decision=true`；不满足 → 403 `RBAC_DENIED` / `default-deny`；不传上下文 → allow 不命中按默认档拒绝（`default-deny`）；非法/脏 deny 条件 fail-closed；`POST /api/rbac/policies` 带非法条件直接 400 且不落库。
- A2：`node --test test/rbac-conditions.test.mjs scripts/test-mcp-satellite-host-rbac.mjs`：真 MCP SDK 子进程卫星 + `createMcpSatelliteHost` 注入 `createMcpRbacAdapter`，`tools/list` 只投影授权工具面（条件 allow 保留、无条件 deny 隐藏），`tools/call` 转发前裁决，超条件/未授权/无身份/策略读面异常均返回 `RBAC_DENIED` 或空工具面，且每次判定落 `channel=mcp` 决策记录。
- A3：`node --test test/rbac-conditions.test.mjs test/team-rbac-routes.test.mjs`：建队模板四层权限项带 `conditions` 编译后落到成员 `rbac` 且交集保留 `args.amount`/`env.tenant`；团队 `rbac/authorize` 带 args/context 返回 200 allow / 403 default-deny；本地 facet 条件策略创建/授权/撤销后下一请求即拒（200 allow / 403 default-deny）；真 PostgreSQL 探针 `scripts/test-rbac-conditions-mcp.mjs --scenario A3` 在同一口径上实测 platform 与 facet 结果一致。
- A4：`node --test test/rbac-runner-bridge.test.mjs scripts/test-runner-fleet-rbac.mjs`：Runner 侧共享 MCP satellite host 注入远端 RBAC adapter，`tools/call` 以 turn_token 经 runner bearer 送回平台 `/api/runner-fleet/rbac/authorize`，按 `fleet_members.rbac`（含 conditions）裁决并落 `fleet_rbac_decisions`；无身份/条件不满足/远端异常 fail-closed 且被拒不转发到业务路由；`tools/list` 无身份仅做工具面投影不隐藏工具；`RUNNER_FLEET_RBAC=0` 可回滚。

## Non-goals

- 不改 `lib/rbac-conditions.js`、`lib/rbac-decision.js`、`lib/rbac-mcp-adapter.js`、`server/mcp-satellite-host.js`、`lib/team-rbac.js`、`lib/rbac-runner-bridge.js`、`agent-runner/fleet-bridge.js`、`facet/rbac-routes.js` 的运行时行为；
- 不改其他 RBAC 故事、不改历史归档 change、不改 `us-rbac-conditions-mcp` 的故事正文与 `status: ready`；
- 不重跑依赖外部集群/真实线上服务的验收（本包以本地真 PG/真路由/真 MCP 子进程探针为准）。

## Impact

- 规格/文档：`product-blueprints/agent-rbac.yaml`（仅 links.changes + version 68 + history v68）、`openspec/changes/agent-rbac-conditions-mcp-evidence/*`、`openspec/specs/agent-rbac-conditions-mcp/spec.md`、`docs/tide/sprints/sprint-20261229-134919/pkt-007-change-summary/instance.json`、`docs/tide/sprints/sprint-20261229-134919/pkt-007-architecture-impact/instance.json`。
- 测试/探针：`test/rbac-conditions.test.mjs`、`test/team-rbac-routes.test.mjs`、`test/rbac-runner-bridge.test.mjs`、`scripts/test-mcp-satellite-host-rbac.mjs`；复用既有 `scripts/test-rbac-conditions-mcp.mjs` 真 PG 探针（不新增运行时依赖）。

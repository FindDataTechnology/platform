---
lane: fix
stories:
  - us-rbac-external-proxy
---

# Change: agent-rbac-external-proxy-evidence

## Why

`us-rbac-external-proxy`（外部系统不改代码经接入代理纳入统一裁决）的实现与判据已经落在当前基线：

- `lib/rbac-business-proxy.js`：`decideProxyRequest` / `executeProxyRequest`（清单匹配、签名凭证验签、统一裁决调用、shadow 放行、enforce 拒绝、裁决点故障 fail-closed 503、清单外写 403、转发剥离全部入口 RBAC/裸身份头并注入本次 `x-rbac-*` 头、`/health` 直通）；
- `scripts/rbac-proxy.mjs`：CLI / `startProxy` / `startProxyFleet` 入口，读磁盘 `rbac/services/<service>.json` 清单；
- `facet/rbac-routes.js`：`POST /api/rbac/authorize` 按签名凭证主体统一裁决并落决策日志（忽略 `body.principal`，无/坏凭证 401 不挂起）；
- `rbac/services/erp.json`：同一份 ERP 服务清单（154 动作、enforce 档）；
- `test/rbac-external-proxy-story.test.mjs`：覆盖 A1–A4 的端到端测试。

但蓝图故事 `us-rbac-external-proxy` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，四条验收场景没有声明到任何可判的 change 上，实时缺口扫描（no-carrier 判定）持续把它列为 story gap，证据链无法闭合。

本 change 只补故事证据载体与可复跑验收声明：不改已经生效的代理/裁决路由行为，不改故事正文与 `status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-external-proxy` — 作为 r-owner，ERP、投研等外部业务 API 在前面挂一层接入代理，就按同一份清单受统一裁决和审计，上游不用改造；马上要切换的业务 API 可以 shadow 观察后再切 enforce，且裁决点故障时不裸奔。

## What Changes

1. 新增真子进程验收探针 `scripts/test-rbac-external-proxy.mjs`：真起子进程 `node scripts/rbac-proxy.mjs`（CLI 参数解析 + `RBAC_IDENTITY_SECRET` 环境 + 端口监听 + SIGTERM 退出，读磁盘 `rbac/services/erp.json`），配合真 Express loopback `registerRbacRoutes`（`POST /api/rbac/authorize`）、桩上游 HTTP 服务与真签名 service 凭证逐场景复跑 A1–A4；支持 `--story us-rbac-external-proxy --scenario A1|A2|A3|A4` 与 `--all`，输出 `PASS us-rbac-external-proxy <场景>` 与末行 `RBAC_EXTERNAL_PROXY pass`，未知参数退出 2、断言失败具名非零退出。
2. 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把四条验收场景 A1/A2/A3/A4 绑定到自包含判据命令 `node --test test/rbac-external-proxy-story.test.mjs && node scripts/test-rbac-external-proxy.mjs --story us-rbac-external-proxy --scenario <A1|A2|A3|A4>`。
3. 新增 `specs/agent-rbac-external-proxy/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-external-proxy/spec.md`，锁住 A1–A4 的接入代理契约与两条判据。
4. 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-external-proxy` 故事上登记 `links.changes: [agent-rbac-external-proxy-evidence]`（`status: ready` 保持不变），蓝图 `version: 64 → 65` 并追加 `history` v65。

## 判据口径

- A1：`rbac/services/erp.json` + 桩上游 + 有效签名 service 凭证，经 `scripts/rbac-proxy.mjs`（含 CLI 子进程）授权读：先 `POST /api/rbac/authorize`（`x-rbac-identity` 原样送 Facet 验签，body 主体/动作/资源/通道/args 正确），放行后才转发上游；上游收到 `x-rbac-verdict=allow`、`x-rbac-principal=service:erp-proxy`、`x-rbac-mode=enforce`、`x-rbac-resource=api:erp/orders-list`，且收不到入口 `x-rbac-identity` / `Authorization: Bearer rbac1.*` / 裸 `x-facet-agent-id|team-id|role-id|agent-owner` 头；决策日志 1 条 allow。
- A2：同一只读凭证在 enforce 档经代理写 `orders-create`（POST `/erp/supply-chain/v1/ue/orders`）：`amount=5000` 命中条件策略上限 → `403 RBAC_DENIED`（`resource=api:erp/orders-create`、`action=create`）且上游请求数 0；`body.amount` / `body.sku` 进入 authorize `args` 与 `context.args` 供条件策略求值；同策略 `amount=500` 放行 200、上游收到原 body、决策命中 `erp-proxy-create-small`。
- A3：shadow 档写请求即使裁决拒绝也转发上游，入口与上游头均为 `x-rbac-mode=shadow`、`x-rbac-verdict=deny`；Facet 不可达或返回非法（HTTP 200 但无布尔 `decision`）→ `503 RBAC_UNAVAILABLE` 且不转发；清单外写请求 → `403 RBAC_ROUTE_UNMAPPED`、不转发、不打扰裁决点；`GET /health` 直通 `200 {ok:true}`，不转发、不访问裁决点。
- A4：签名 service 凭证调用 `POST /api/rbac/authorize` 且 body 携带伪造 `principal` → 按凭证主体 `service:erp-proxy` 裁决（忽略 `body.principal`）并落 1 条决策日志（`channel=business-api:erp`）；无凭证 401、坏凭证 401 `RBAC_IDENTITY_INVALID`（3 秒超时保护内返回不挂起），均不落决策日志。

## Non-goals

- 不改 `lib/rbac-business-proxy.js`、`scripts/rbac-proxy.mjs`、`facet/rbac-routes.js`、`rbac/services/*.json` 的运行时行为与清单内容；
- 不改其他 RBAC 故事、不改历史归档 change、不改 `us-rbac-external-proxy` 的故事正文与 `status: ready`；
- 不重跑真实 ERP 上游/数据库验收（`scripts/rbac-erp-acceptance.mjs` 属既有 `us-rbac-erp-enforce-pilot` 证据，依赖本机真实依赖）。

## Impact

- 规格/文档：`product-blueprints/agent-rbac.yaml`（仅 links.changes + version 65 + history v65）、`openspec/changes/agent-rbac-external-proxy-evidence/*`、`openspec/specs/agent-rbac-external-proxy/spec.md`、`docs/tide/sprints/sprint-1798513213040/pkt-032-change-summary/instance.json`。
- 测试/探针：新增 `scripts/test-rbac-external-proxy.mjs`；复用 `test/rbac-external-proxy-story.test.mjs` 与既有代理/裁决路由测试（不新增运行时依赖）。
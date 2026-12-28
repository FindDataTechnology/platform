---
lane: fix
stories:
  - us-mkt-egress-failure-visible
---

# Change: marketing-egress-failure-visible-evidence

## Why

`marketing` 蓝图的 `us-mkt-egress-failure-visible`（出口层失败可见，不静默吞成空结果，当前 `status: draft`）需要可执行的验收载体：境外信号查询经 `marketing-signals` MCP 与出口层（fd-proxy-service）取回，出口层超时必须返回明确失败态并点名失败跳与重试时机，不能与「查询成功但无结果」混成同一种空结果；出口层恢复后重跑同一查询必须拿到信号，失败期间的查询不得产生半截线索。

本 change 补齐 `lib/marketing-signals.js` 只读查询与失败分类、已挂载营销只读面 `GET /api/solution/marketing/signals` 的显式失败态路由、真实 loopback 场景判据与 change/蓝图双侧登记；不修改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`，避免重复上次自动落地 main 的冲突，也不把故事 `status` 手改成 verified。

## Stories

- `us-mkt-egress-failure-visible` — 出口层失败可见，不静默吞成空结果（r-marketing-ops / r-agent）。

## What Changes

1. 新增 `lib/marketing-signals.js`：`normalizeSignalsQuery`、`classifySignalsError` / `classifySourceFailure`（超时按阶段归跳：握手→`marketing-signals-mcp`，工具调用→`egress`）、`buildSignalsPayload` / `buildSignalsFailure`（`ok` / `empty` / `partial` / `failed` 四态，失败带 `failed_hop`、`failure`、`retry{retryable,retry_after_sec,retry_after_at,hint}`；仅 `ok` 产出完整 `leads`）、`queryMarketingSignals`（可选 `leadSink` 只在成功时投递线索，失败/部分结果不投递）、`renderMarketingSignalsText`（失败与空结果文案不同）。
2. 新增 `server/routes/marketing-signals.js`：`GET /api/solution/marketing/signals` 只读面，失败返回 HTTP 503 + `Retry-After` + `status:"failed"` 机读载荷，空结果返回 HTTP 200 + `status:"empty"`，非法查询 400；`Cache-Control: no-store` 保证失败不被缓存、恢复后重跑会重新请求上游。在既有已挂载入口 `server/routes/market-concept-read.js` 的 `registerMarketConceptReadRoutes` 内注册（不改 `server.js` / RBAC 宿主写路由表）。
3. 新增 `scripts/test-marketing-egress-failure-visible.mjs`：本地 loopback 假 marketing-signals MCP（真实 HTTP）+ 已挂载营销只读路由装配，真跑 `acc-mkt-eg-1` / `acc-mkt-eg-2`。
4. 新增 `test/marketing-signals.test.mjs`：纯分类/状态语义单测 + 真实 loopback MCP 客户端/路由集成测试 + 出口超时→恢复重试全链路测试（含真实 loopback HTTP）。
5. 新增 `scripts/probe-marketing-signals.mjs`：可对真实网关 `marketing-signals` 面做只读探针并落带日期回执（token 不打印）。
6. 新增 `openspec/changes/marketing-egress-failure-visible-evidence/`（`.openspec.yaml`、`acceptance.yaml` 2 条 `command-succeeds` 声明、`proposal.md`、`tasks.md`、`tasks.yaml`、`specs/marketing-egress-failure-visible-evidence/spec.md`）并同步 `openspec/specs/marketing-egress-failure-visible-evidence/spec.md`。
7. `product-blueprints/marketing.yaml` 为 `us-mkt-egress-failure-visible` 登记 `links.changes: [marketing-egress-failure-visible-evidence]`，version 5→6，updated 2026-12-29，追加 history v6；故事正文、acceptance、`status: draft` 保持不变。
8. 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-064-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）。

## 判据口径

- `acc-mkt-eg-1`（Given 出口层超时；When 请求境外信号；Then 返回明确失败态（含哪一跳失败），区别于「查询成功但无结果」）：真跑 `scripts/test-marketing-egress-failure-visible.mjs --story us-mkt-egress-failure-visible --scenario acc-mkt-eg-1`。loopback 假 MCP 的 `tools/call` 不响应触发出口层超时，经 `registerMarketConceptReadRoutes` 已挂载的 `/api/solution/marketing/signals` 返回 HTTP 503：`status:"failed"`、`ok:false`、`query_succeeded:false`、`available:false`、`failed_hop:"egress"`、`failure.code:"EGRESS_TIMEOUT"`、`failure.hop_label` 含「出口层」、`retry.retryable:true`、`retry.retry_after_sec:30` 与 `retry_after_at`，`signals/leads=[]`、`partial_results:false`，`Retry-After:30`，文案区分「境外信号查询失败（不是「没有信号」）」；同一入口切到零行成功返回 HTTP 200：`status:"empty"`、`ok:true`、`query_succeeded:true`、`available:true`、`failed_hop:null`、`failure:null`、`retry:null`、`count:0`，文案为「查询成功，但没有信号」。
- `acc-mkt-eg-2`（Given 一次出口失败后的重试；When 出口层恢复后重跑同一查询；Then 拿到信号，且失败期间的查询不产生半截线索）：真跑 `scripts/test-marketing-egress-failure-visible.mjs --story us-mkt-egress-failure-visible --scenario acc-mkt-eg-2`。同一 URL 首次 503 出口失败时 `signals=[]`、`leads=[]`、`leadSink` 实收 0 条；假 MCP 恢复 `ok` 后重跑同一 URL，HTTP 200 `status:"ok"`、`failed_hop:null`、`count:2`、`signals=2`、`leads=2`、`leads_complete:true`、`leadSink` 收到 2 条完整线索（每条带 `source/date/signal`），且上游 `signals_recent` 工具调用计数 ≥2（失败结果未被缓存或复用）。

## 非目标

- 不修改 `product-blueprints/marketing.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）。
- 不修改 `server.js`、`lib/rbac-host-routes.js`、`rbac/services/facet-host.json`（避免重复上次自动落地 main 的合并冲突）。
- 不接真实外部线索/战役存储；`leadSink` 只定义完整成功时才投递的契约，由调用方注入落库。

## Impact

- 代码：`lib/marketing-signals.js`、`server/routes/marketing-signals.js`、`server/routes/market-concept-read.js`（仅 2 行挂载）、`scripts/probe-marketing-signals.mjs`。
- 测试：`test/marketing-signals.test.mjs`、`scripts/test-marketing-egress-failure-visible.mjs`。
- 文档/规格：`openspec/changes/marketing-egress-failure-visible-evidence/*`（含 2026-12-29 真实网关只读探针回执 3 份）、`openspec/specs/marketing-egress-failure-visible-evidence/spec.md`、`product-blueprints/marketing.yaml`（links + version 6 / history）。
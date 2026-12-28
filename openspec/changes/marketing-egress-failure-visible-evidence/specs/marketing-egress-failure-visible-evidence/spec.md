# marketing-egress-failure-visible-evidence Specification

## Purpose

锁定 `us-mkt-egress-failure-visible` 故事的场景判据与双侧登记：境外信号查询在出口层超时时返回明确失败态（点名失败跳 `egress` 与重试时机），与「查询成功但无结果」分开（`acc-mkt-eg-1`）；出口层恢复后重跑同一查询拿到信号，失败期间的查询不产生半截线索（`acc-mkt-eg-2`）。

## ADDED Requirements

### Requirement: us-mkt-egress-failure-visible 的验收以出口超时显式失败态与恢复重试真跑为证据源

`marketing` 蓝图的 `us-mkt-egress-failure-visible` SHALL 以 `lib/marketing-signals.js`（`queryMarketingSignals` / `classifySignalsError` / `buildSignalsPayload` / `buildSignalsFailure`）与 `server/routes/marketing-signals.js` 的 `GET /api/solution/marketing/signals` 只读面为验收对象；判据 MUST 是真跑路径（loopback 假 marketing-signals MCP HTTP 服务 + 已挂载营销只读路由 + 真实 fetch），失败态未点名失败跳、未给重试时机、与空结果混淆或失败期间产出线索 MUST 报红。

#### Scenario: 出口层超时返回明确失败态（含失败跳与重试时机），区别于查询成功但无结果

- **WHEN** 运行 `node scripts/test-marketing-egress-failure-visible.mjs --story us-mkt-egress-failure-visible --scenario acc-mkt-eg-1`
- **THEN** 退出 0：假 MCP `tools/call` 不响应触发出口层超时，已挂载的 `/api/solution/marketing/signals` 返回 HTTP 503，`Retry-After: 30`，载荷 `status:"failed"`、`ok:false`、`query_succeeded:false`、`available:false`、`failed_hop:"egress"`、`failure.code:"EGRESS_TIMEOUT"`、`failure.hop_label` 含「出口层」、`retry.retryable:true`、`retry.retry_after_sec:30` 与 `retry_after_at`、`signals=[]`、`leads=[]`、`partial_results:false`，文案含「境外信号查询失败（不是「没有信号」）」；同一入口切到零行成功返回 HTTP 200、`status:"empty"`、`ok:true`、`query_succeeded:true`、`available:true`、`failed_hop:null`、`failure:null`、`retry:null`、`count:0`，文案含「查询成功，但没有信号」

#### Scenario: 出口失败后重试（出口层恢复后重跑同一查询）拿到信号且失败期间不产生半截线索

- **WHEN** 运行 `node scripts/test-marketing-egress-failure-visible.mjs --story us-mkt-egress-failure-visible --scenario acc-mkt-eg-2`
- **THEN** 退出 0：同一查询 URL 首次返回 HTTP 503 出口失败时 `signals=[]`、`leads=[]`、`leadSink` 实收 0 条；假 MCP 恢复 `ok` 后重跑同一 URL 返回 HTTP 200、`status:"ok"`、`failed_hop:null`、`count:2`、`signals=2`、`leads=2`、`leads_complete:true`、`leadSink` 实收 2 条完整线索（每条带 `source/date/signal`），且上游 `signals_recent` 调用次数 ≥2（失败结果未被缓存或复用）
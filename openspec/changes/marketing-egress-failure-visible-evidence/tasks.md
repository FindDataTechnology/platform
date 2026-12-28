# Tasks

## 1. 故事证据载体与最小实现

- [x] 1.1 `lib/marketing-signals.js`：境外信号只读查询（`marketing-signals` MCP `signals_recent` / `signals_by_entity`），超时按阶段归跳（握手→MCP，工具调用→出口层），产出 `ok` / `empty` / `partial` / `failed` 四态；失败带 `failed_hop`、`failure`、`retry` 重试时机；仅 `ok` 产出完整 `leads` 并经 `leadSink` 投递（失败/部分结果不投递）
- [x] 1.2 `server/routes/marketing-signals.js` + `server/routes/market-concept-read.js`：`GET /api/solution/marketing/signals` 只读面（失败 503 + `Retry-After` + `status:"failed"`；空结果 200 + `status:"empty"`；非法参数 400；`Cache-Control: no-store`），复用既有已挂载的营销只读面注册入口，不改 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`
- [x] 1.3 `test/marketing-signals.test.mjs`：纯分类/状态语义单测 + 真实 loopback HTTP MCP 客户端/路由集成测试 + 出口超时→恢复重试不产生半截线索测试（16 条）
- [x] 1.4 `scripts/test-marketing-egress-failure-visible.mjs`：`us-mkt-egress-failure-visible.acc-mkt-eg-1` / `.acc-mkt-eg-2` 两条场景判据（loopback 假 MCP + 已挂载路由真跑）
- [x] 1.5 `scripts/probe-marketing-signals.mjs`：真实网关 `marketing-signals` 只读探针（token 不打印，可 `--snapshot` 落回执）
- [x] 1.6 新增 `openspec/changes/marketing-egress-failure-visible-evidence/`（`.openspec.yaml`、`acceptance.yaml` 2 条 `command-succeeds` 声明、`proposal.md`、`tasks.md`、`tasks.yaml`、`specs/marketing-egress-failure-visible-evidence/spec.md`）并同步 `openspec/specs/marketing-egress-failure-visible-evidence/spec.md`
- [x] 1.7 `product-blueprints/marketing.yaml` 为 `us-mkt-egress-failure-visible` 登记 `links.changes: [marketing-egress-failure-visible-evidence]`（`status: draft` 保持不改），version 5 → 6，updated 2026-12-29，追加 history v6
- [x] 1.8 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-064-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node scripts/test-marketing-egress-failure-visible.mjs --story us-mkt-egress-failure-visible --scenario acc-mkt-eg-1` → `pass`（出口层超时 503 failed/hop=egress/EGRESS_TIMEOUT/retry 30s；同入口零行 200 empty，状态与文案可分）
- [x] 2.2 `node scripts/test-marketing-egress-failure-visible.mjs --story us-mkt-egress-failure-visible --scenario acc-mkt-eg-2` → `pass`（失败期 leads=0/sink=0；恢复后重跑同一查询 200 ok signals=2 leads=2 完整）
- [x] 2.3 `node --test test/marketing-signals.test.mjs` → `tests 16 / pass 16 / fail 0`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs marketing-egress-failure-visible-evidence` → valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml` + `changes --strict` → 通过；`openspec validate marketing-egress-failure-visible-evidence --type change --strict` 与 `--type spec --strict` → valid
- [x] 2.6 `git diff --check` 通过；未触碰上次自动落地 main 冲突的 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`
- [x] 2.7 真实网关只读探针（`node scripts/probe-marketing-signals.mjs`，2026-12-28T17:46:36-17:47:03Z）：默认源 `--limit 3` 实测 `status:"partial"`（4 条信号 + ted-notices `Connection refused` 出口错误，`failed_hop:"egress"`、`EGRESS_ERROR`、重试 30s、`leads=0`），`--sources ted-notices --limit 2` 实测 `status:"empty"`（查询成功但 0 行），`--sources worldbank-procnotices,nfra-penalty --limit 1` 实测 `status:"ok"`（1 条信号、`leads=1` 完整）；三份带 `--snapshot` 回执分别落盘为 `receipts/2026-12-29-marketing-signals-live-partial.json` / `...-live-empty.json` / `...-live-ok.json`

## Workflow follow-up

- 故事保持 draft，由 Tide gate/verdict 按本 change 的 `acceptance.yaml` 与实测证据判定是否 verified；归档时把 `specs/marketing-egress-failure-visible-evidence/spec.md` 合并进 `openspec/specs/marketing-egress-failure-visible-evidence/spec.md`（已同步落盘）。
- 后续改动 `lib/marketing-signals.js` 或 `server/routes/marketing-signals.js` 后，重跑两条场景判据与 16 条单测确认口径未漂移。
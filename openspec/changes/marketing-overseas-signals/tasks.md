# Tasks: marketing-overseas-signals

## 1. 故事证据载体与最小实现

- [x] 1.1 `lib/marketing-signals.js`：`extractSignalRows` 归一化 `signals_recent`（`signals[]`）与 `signals_by_entity`（`entities[].signals[]`）两种实测形状；凭据缺失/未授权显式归类（`credentials_missing=true`、`retryable=false`，文本写明「凭据缺失」）；`Connection refused` / `urlopen` / `取数失败` 归到出口层 `EGRESS_ERROR`；失败态 `signals=[]` / `leads=[]`
- [x] 1.2 `server/routes/marketing-signals.js`：无注入 client 且未配置 `MARKETING_SIGNALS_MCP_TOKEN` 时直接返回 503 `MCP_CREDENTIALS_MISSING`（不请求、不伪造信号行）；401/403 仍为 503 `MCP_UNAUTHORIZED`（`credentials_missing=true`）
- [x] 1.3 `scripts/probe-marketing-signals.mjs`：新增 `--receipt <path>` 模式（工具面 + 境外采购/默认/含 ted/按实体探针 + 无凭据失败探针，带重试，token 不入回执）
- [x] 1.4 2026-12-29 带日期回执：`receipts/2026-12-29-marketing-signals.json`（`captured_at=2026-12-28T18:31:48.319Z`）与 `receipts/2026-12-29-marketing-signals-egress-failure.json`（`captured_at=2026-12-28T18:32:02.330Z`，出口层 `Connection refused`）
- [x] 1.5 `scripts/test-marketing-stories.mjs`：`us-mkt-overseas-signals.acc-mkt-signal-1` / `.acc-mkt-signal-2` 两条场景判据（回执回放 + 实现行为）
- [x] 1.6 `test/marketing-signals.test.mjs`：补充 `signals_by_entity` 归一化、凭据缺失（路由预检 503 + 上游 401）与出口层 connection refused 归类测试
- [x] 1.7 新增 `openspec/changes/marketing-overseas-signals/`（`.openspec.yaml`、`acceptance.yaml` 2 条 `command-succeeds` 声明、`proposal.md`、`tasks.yaml`、`tasks.md`、`specs/marketing-overseas-signals/spec.md`）并同步主 spec `openspec/specs/marketing-overseas-signals/spec.md`
- [x] 1.8 `product-blueprints/marketing.yaml` 为 `us-mkt-overseas-signals` 登记 `links.changes: [marketing-overseas-signals]`（`status: draft` 保持不改），version 7 → 8，updated 2026-12-29，追加 history v8
- [x] 1.9 补全 `docs/tide/sprints/sprint-20261229-000715/pkt-106-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 `node --test --test-timeout=30000 test/marketing-signals.test.mjs` → tests 19 / pass 19 / fail 0
- [x] 2.2 `node scripts/test-marketing-stories.mjs --story us-mkt-overseas-signals --scenario acc-mkt-signal-1` → pass（回执 worldbank-procnotices 5 条真实世行采购公告，每条带来源与日期 2026-12-16；signals_by_entity 同样归一化 5 条）
- [x] 2.3 `node scripts/test-marketing-stories.mjs --story us-mkt-overseas-signals --scenario acc-mkt-signal-2` → pass（无 token 实测 401 → failed@marketing-signals-mcp/MCP_UNAUTHORIZED/credentials_missing=true/0 行；ted → partial 无伪造行；出口层 Connection refused → failed@egress/EGRESS_ERROR/0 行 0 线索 + 30s 重试）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs marketing-overseas-signals` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml`、`openspec validate marketing-overseas-signals --type change --strict` 与 `--type spec --strict` → 通过
- [x] 2.6 `node scripts/test-marketing-egress-failure-visible.mjs --story us-mkt-egress-failure-visible --scenario acc-mkt-eg-1|acc-mkt-eg-2` 回归 → pass；`git diff --check` 通过；未触碰 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`

## Workflow follow-up

- 故事保持 draft，由 Tide gate/verdict 按本 change 的 `acceptance.yaml` 与带日期回执判定是否 verified；归档时把 `specs/marketing-overseas-signals/spec.md` 合并进 `openspec/specs/`（判据脚本回执路径兼容归档前后位置）。
- 后续改动 `lib/marketing-signals.js` / `server/routes/marketing-signals.js` 后，重跑两条场景判据、19 条单测与两条既有 egress 场景判据确认口径未漂移。
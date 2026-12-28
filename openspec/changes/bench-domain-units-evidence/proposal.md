---
lane: fix
stories:
  - us-bench-domain-units
---

# Change: bench-domain-units-evidence

## Why

`us-bench-domain-units`（按领域查看领域单元与指标覆盖）的实现在本仓落地：

- `lib/bench-domain-units.js`：纯函数规则。`buildDomainListView` 把知验台 MCP `domain_list` 行归一化为统一字段（key / name / path / parent_key / canonical / is_eval / label），始终列出 legal / gov / ontology 三域并标出 `available` / `missing_domains` 与活键 `domain_key`（ontology 的活键是 `data-ontology`），非评测域保留但不混进三域；`buildDomainUnitsView` 把 `domain_units` 行归一化为固定字段集 `external_key / kind / tier / keys / display_columns / preview / updated_at / domain`，从显式字段或 `data-ontology` 实体声明的 `preview` 原文（「主键 (...)」「显示列 ...」）解析 `keys` / `display_columns`，上游未声明时保持 `null` 绝不臆造，并统计 `coverage`（by_kind / by_tier / entity_count / with_keys / with_display_columns / 缺失计数）与 `gaps`（缺口可见）；`domain_context` 的 `unit_total` / `unit_counts_by_kind` 仅在存在时并入 coverage 并如实标注 `truncated` 与 `scope`（单页样本不冒充全域）；未知域由 `normalizeUnitDomain` 抛 `RangeError` fail-closed；
- `lib/bench-pipeline-client.js`：抽出共享的 `callBenchMcpTool`（initialize → notifications/initialized → tools/call，Bearer 鉴权，401/403 归 `auth`）；`fetchDomainList` / `domainListViewFromMcp` / `fetchDomainUnits` / `domainUnitsViewFromMcp` 先调 `domain_list` 解析活键再调 `domain_units`（`domain_context` 可选，失败只记 `context_error` 不丢单元）；未知域 / 非法 limit 在发请求前拒绝；缺 `BENCH_MCP_TOKEN` 在开连接前拒绝；
- `server/bench-ops-mcp.js`：MCP 读面工具 `bench_domain_list` / `bench_domain_units`（结构化信封：成功 JSON、失败 `isError`）；
- 测试与夹具：`test/bench-domain-units.test.mjs`（17 条：纯函数、MCP 客户端、鉴权拒绝、工具面）、`test/fixtures/bench/domain-list-2026-12-28.json` 等 4 份 2026-12-28 实读知验台 MCP 回执夹具；
- `scripts/test-bench-stories.mjs`：新增 `us-bench-domain-units.acc-bench-units-1` 与 `acc-bench-units-2` 两条可复跑场景判据。

但 `product-blueprints/bench.yaml` 的 `us-bench-domain-units` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此仍把它列为 story gap，场景证据链无法闭合。本 change 补可复跑场景判据、建立 story-evidence change 并在蓝图登记 `links.changes`，不改既有实现口径，也不把故事 `status` 手改为 verified。

## Stories

- `us-bench-domain-units` — 评测与研究者要在法 / 政 / 本体三域中选一个，查看该域的实体声明与指标覆盖，以便评测配置新 rubric 时知道该域已有哪些单元可复用，哪些还缺口。

## What Changes

1. 新增 `scripts/test-bench-stories.mjs` 判据 `us-bench-domain-units.acc-bench-units-1`：读取 2026-12-28 实读 `domain_list` 与 `domain_units(legal, limit=50)` 回执夹具，调用真实 `buildDomainListView` / `buildDomainUnitsView`——断言 `available_domains` 含 legal / gov / ontology 且 ontology 活键为 `data-ontology`，`domain_units(domain=legal)` 返回 50 条非空实体/单元声明，每条必备字段 `external_key / kind / tier / keys / display_columns` 均存在（legal 活行未声明 keys/display_columns 时为 null，不臆造）；同套实现另有 17 条单测覆盖 `domain_list → domain_units → domain_context` 握手、ontology 别名解析、`preview` 原文解析（`主键 (code, metric, period)` / `显示列 code, name, metric, period`）、覆盖缺口与未知域/非法 limit 拒绝。
2. 新增 `scripts/test-bench-stories.mjs` 判据 `us-bench-domain-units.acc-bench-units-2`：核对 market-catalog 的 zhiyantai 条目声明 `Authorization` 头、bench 域 `access=auth` 与 `evidence.public_ok=false`；同套单测另覆盖缺 `BENCH_MCP_TOKEN` 在发请求前拒绝、握手前或工具调用阶段 401/403 归 `auth` 且错误文本不泄露 token、不返回任何 `external_key` 评测数据。
3. 新增 `acceptance.yaml`：2 条 `command-succeeds` 声明（`us-bench-domain-units.acc-bench-units-1` / `acc-bench-units-2`），target 指向 `node scripts/test-bench-stories.mjs --story us-bench-domain-units --scenario <id>`，expect 为 `pass`。
4. 新增 `specs/bench-domain-units-evidence/spec.md` 规格增量：锁定两场景判据口径、领域单元字段集与缺口/覆盖口径、鉴权拒绝行为与声明/蓝图双侧登记。
5. `product-blueprints/bench.yaml`：为 `us-bench-domain-units` 登记 `links.changes: [bench-domain-units-evidence]`，version 6→7、updated 2026-12-29 并追加 history v7；故事正文、验收文本与 `status: draft` 保持不变（不手改 verified）。

## 判据口径

- `node scripts/test-bench-stories.mjs --story us-bench-domain-units --scenario acc-bench-units-1` → `pass us-bench-domain-units.acc-bench-units-1: ...`（exit 0）。
- `node scripts/test-bench-stories.mjs --story us-bench-domain-units --scenario acc-bench-units-2` → `pass us-bench-domain-units.acc-bench-units-2: ...`（exit 0）。
- `node --test test/bench-domain-units.test.mjs` → 17/17 全绿。
- `node scripts/check-story-acceptance-decl.mjs bench-domain-units-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → `OK — 10 story(ies), version 7`。
- `openspec validate bench-domain-units-evidence --strict` → valid。

## Non-goals

- 不联网调用真实 law-bench / 知验台 MCP（本机无活凭据；判据走 2026-12-28 原样回执夹具 + scripted MCP transport）；
- 不改 `product-blueprints/bench.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文；
- 不改其他 bench 故事实现，不重复实现其他领域单元能力。

## Impact

- 实现：`lib/bench-domain-units.js`（新增）、`lib/bench-pipeline-client.js`（共享 MCP 调用 + 领域单元读取）、`server/bench-ops-mcp.js`（`bench_domain_list` / `bench_domain_units` 工具）、`mcp.example.json`（注释登记）；
- 测试：`test/bench-domain-units.test.mjs`、`test/fixtures/bench/*.json`、`scripts/test-bench-stories.mjs`（+2 条场景判据）；
- 文档/规格：`openspec/changes/bench-domain-units-evidence/*`、`product-blueprints/bench.yaml`（links + version 6→7 + history v7）。
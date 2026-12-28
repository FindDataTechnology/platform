# bench-domain-units-evidence Specification

## Purpose

锁定 bench 蓝图 `us-bench-domain-units` 的故事证据口径：以本仓 `lib/bench-domain-units.js`、`lib/bench-pipeline-client.js`、`server/bench-ops-mcp.js` 的真实执行结果（含 2026-12-28 实读知验台 MCP 原样回执夹具与 scripted MCP transport）为证据源，判定「`domain_list` 可用域清单含 legal / gov / ontology，以 bench 面身份调 `domain_units(domain=legal)` 返回每条至少含 external_key、kind、tier、keys、display_columns 的声明列表」与「未登录或凭据失效时按网关鉴权拒绝、不返回评测数据」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: domain_list 三域可用性与活键解析

`domain_list` 视图 MUST 始终列出 legal / gov / ontology 三域并给出 `available` / `missing_domains` 与上游活键 `domain_key`（ontology 的活键为 `data-ontology`，非评测域保留但不混进三域）；`domain_units` 按域查询 MUST 经 `domain_list` 解析活键后再调用，未知域 MUST 在发请求前拒绝（fail-closed，不返回假空表）。

#### Scenario: 以 bench 面身份调 domain_units(domain=legal) 前 domain_list 含三域

- **GIVEN** `test/fixtures/bench/domain-list-2026-12-28.json` 为 2026-12-28 实读 `domain_list` 原样回执，含 legal / gov / data-ontology
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-domain-units --scenario acc-bench-units-1`
- **THEN** 退出 0 并输出 `pass us-bench-domain-units.acc-bench-units-1`：`available_domains` 含 legal / gov / ontology，ontology 活键 `domain_key=data-ontology`；同套单测另断言 ontology 别名解析到 `data-ontology` 再调 `domain_units`、缺域拒绝且不再发 `domain_units` 请求、未知域/非法 limit 在发请求前拒绝

### Requirement: 领域单元声明固定字段集与覆盖缺口诚实口径

`domain_units` 返回的每条声明 MUST 含 `external_key`、`kind`、`tier`、`keys`、`display_columns`（外加 `preview`、`updated_at`、`domain`）；`keys` / `display_columns` 仅在显式字段或 `data-ontology` 实体声明 `preview` 原文（「主键 (...)」「显示列 ...」）给出时归一化，上游未声明 MUST 保持 `null` 并在 `coverage` / `gaps` 如实计数，不得臆造；`domain_context` 全域计数仅在可用时并入 `coverage` 并如实标注 `truncated` 与 `scope`。

#### Scenario: domain_units(domain=legal) 返回 50 条含必需字段的声明且缺口可见

- **GIVEN** `test/fixtures/bench/domain-units-legal-2026-12-28.json` 为 2026-12-28 实读 `domain_units(domain=legal, limit=50)` 的 50 条原样回执，`domain-units-ontology-entities-2026-12-28.json` 为 data-ontology 实体声明回执
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-domain-units --scenario acc-bench-units-1` 与 `node --test test/bench-domain-units.test.mjs`
- **THEN** 前者断言 `domain_units(domain=legal)` 返回 50 条且每条含 `external_key / kind / tier / keys / display_columns`（未声明项为 null，不臆造）；后者 17/17 全绿，断言 `preview` 原文解析 `keys=["code","metric","period"]` 与 `display_columns=["code","name","metric","period"]`、coverage/gaps 口径、domain_context 失败不丢单元与 `context_error` 如实记录

### Requirement: 未登录或凭据失效按网关鉴权拒绝，不返回评测数据

缺网关凭据（`BENCH_MCP_TOKEN` 及回退均无）时 MUST 在打开连接前拒绝并点名缺失凭据；网关或工具调用返回 401/403 时 MUST 归类为 `auth` 且错误文本不得泄露 token、不得回落成空列表或返回任何 `external_key` 评测数据；`bench_domain_list` / `bench_domain_units` 工具面在鉴权拒绝时 MUST 返回 `isError` 结构化信封。

#### Scenario: 未登录或凭据失效被网关鉴权拒绝且不返回评测数据

- **GIVEN** market-catalog 的 zhiyantai 条目声明 `Authorization: Bearer <token>` 头；bench 域 `access=auth` 且 `evidence.public_ok=false`；MCP 客户端在缺凭据或 401/403 下执行
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-domain-units --scenario acc-bench-units-2`
- **THEN** 退出 0 并输出 `pass us-bench-domain-units.acc-bench-units-2`：zhiyantai 声明 Authorization、bench access=auth、evidence.public_ok=false 三项鉴权门证据锚成立；同套单测断言缺凭据在开连接前拒绝（点名 `BENCH_MCP_TOKEN`）、握手前与 tools/call 阶段的 401/403 均归 `auth` 且错误文本不含 token 与 `external_key`、工具面返回 `isError` 信封

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-domain-units-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/bench.yaml` 的 `us-bench-domain-units` MUST 在 `links.changes` 登记 `bench-domain-units-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-domain-units-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml`
- **THEN** 前者输出 `bench-domain-units-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench.yaml: OK — 10 story(ies), version 7`（exit 0）
# Tasks

## 1. 故事实现与场景证据载体

- [x] 1.1 落地 `lib/bench-domain-units.js`：`buildDomainListView`（legal / gov / ontology 三域可用性与活键 domain_key、missing_domains、非评测域保留不混入）、`buildDomainUnitsView`（固定字段集 external_key / kind / tier / keys / display_columns / preview / updated_at / domain，preview 原文解析 keys/display_columns 不臆造，coverage 按 kind/tier 计数与缺口 gaps，domain_context 全域计数按 truncated/scope 如实标注）、未知域 fail-closed（RangeError）
- [x] 1.2 扩展 `lib/bench-pipeline-client.js`：抽出 `callBenchMcpTool` 共享 MCP 握手，新增 `fetchDomainList` / `domainListViewFromMcp` / `fetchDomainUnits` / `domainUnitsViewFromMcp`（domain_list → domain_units → 可选 domain_context；未知域/非法 limit 发请求前拒绝；缺凭据/401/403 按 auth 拒绝且不泄露 token）
- [x] 1.3 扩展 `server/bench-ops-mcp.js`：新增读面工具 `bench_domain_list` 与 `bench_domain_units`（结构化 JSON 信封与 isError 错误信封）并登记 HANDLERS；`mcp.example.json` bench-ops 注释同步登记两工具
- [x] 1.4 新增 `test/bench-domain-units.test.mjs`（17 条：纯函数、MCP 客户端、鉴权拒绝、工具面）与 4 份 2026-12-28 实读知验台 MCP 原样回执夹具（`test/fixtures/bench/domain-list-2026-12-28.json`、`domain-units-legal-2026-12-28.json`、`domain-units-ontology-entities-2026-12-28.json`、`domain-context-2026-12-28.json`）
- [x] 1.5 `scripts/test-bench-stories.mjs` 新增 `us-bench-domain-units.acc-bench-units-1` 与 `acc-bench-units-2` 两条可复跑判据
- [x] 1.6 新增 `acceptance.yaml`，以 `command-succeeds` 绑定两条场景到 `node scripts/test-bench-stories.mjs --story us-bench-domain-units --scenario acc-bench-units-1|2`，expect `pass`
- [x] 1.7 新增 `specs/bench-domain-units-evidence/spec.md` 规格增量（两场景口径 + 字段/缺口/鉴权行为 + 声明/蓝图双侧登记）
- [x] 1.8 `product-blueprints/bench.yaml` 为 `us-bench-domain-units` 登记 `links.changes: [bench-domain-units-evidence]`，version 6→7、updated 2026-12-29 并追加 history v7（`status: draft` 保持不变）

## 2. 验证

- [x] 2.1 `node scripts/test-bench-stories.mjs --story us-bench-domain-units --scenario acc-bench-units-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-bench-stories.mjs --story us-bench-domain-units --scenario acc-bench-units-2` → pass（exit 0）
- [x] 2.3 `node --test test/bench-domain-units.test.mjs` → tests 17 / pass 17 / fail 0
- [x] 2.4 相关既有 bench 单测（pipeline-client / batch-list / batch-quarantine / batch-compare / batch-provenance）43/43 全绿
- [x] 2.5 既有 bench 场景判据保持 pass
- [x] 2.6 `node scripts/check-story-acceptance-decl.mjs bench-domain-units-evidence` → 2 scenario declaration(s) valid
- [x] 2.7 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → OK — 10 story(ies), version 7
- [x] 2.8 `openspec validate bench-domain-units-evidence --strict` → valid
- [x] 2.9 `node --check`、biome check、`git diff --check` 通过

## Workflow follow-up

- 归档时把 `specs/bench-domain-units-evidence/spec.md` 合并进 `openspec/specs/bench-domain-units-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-bench-domain-units` 的 `status` 保持 `draft`，本 change 不手改蓝图状态。
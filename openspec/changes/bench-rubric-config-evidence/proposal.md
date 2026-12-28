---
lane: fix
stories:
  - us-bench-rubric-config
---

# Change: bench-rubric-config-evidence

## Why

`us-bench-rubric-config`（按域管理评测配置）的实现在本仓已落地：

- `lib/bench-rubric-config.js`：按域配置纯规则——legal / gov / ontology 三域校验（`data-ontology` 别名归一）、temperature 0–2 校验、配置合并与缺失字段判定、`buildSelfHealRunArgs` 以本域配置的 rubric / temperature / contract_type 为准（冲突覆盖在发请求前拒绝）、`normalizeDomainSelfHealReceipt` 归一化出 `run_id` / `score` / `n_passed` / `n_criteria`、`buildDomainPipelineListView` 按本域 `rubric_name` 归属批次（显式本域错 rubric 列 `mismatched`，两域同 rubric 标 `shared_rubric_with` 且 `isolation_ok=false`）；
- `lib/bench-rubric-config-store.js`：按域配置持久化（`BENCH_DOMAIN_CONFIG`，缺省 `~/.facet/bench-domain-config.json`），一域一槽原子写入，改一域不触碰另外两域，损坏 fail-closed；
- `lib/bench-pipeline-client.js`：`prompt_create` / `prompt_get` / `prompt_delete` / `self_heal_pipeline_run` / `pipeline_list` 域级入口（`createDomainPrompt` / `runDomainSelfHeal` / `pipelineListForDomain` 等）；
- `server/bench-ops-mcp.js`：7 个域级工具（`bench_domain_config_set/get`、`bench_domain_prompt_create/get/delete`、`bench_domain_self_heal_run`、`bench_domain_pipeline_list`）；
- `test/bench-rubric-config.test.mjs`：24 条单测覆盖按域隔离、store fail-closed、self-heal 参数与回执、pipeline_list 按域过滤与拒绝路径、MCP 工具端到端信封；
- `scripts/test-bench-stories.mjs`：`us-bench-rubric-config.acc-bench-rubric-1/2` 两条场景判据已存在，但原先只驱动纯函数 + 合成夹具。

但 `product-blueprints/bench.yaml` 的 `us-bench-rubric-config` 没有 `links.changes`，也没有承载它的 story-evidence change 与 `acceptance.yaml`，实时缺口扫描因此仍把它列为 story gap，场景证据链无法闭合。本 change 把两条场景判据强化为驱动真实域级客户端 + 真实临时配置 store（经脚本化 MCP 传输），补 `acceptance.yaml` 声明、规格增量与蓝图 `links.changes` 登记，不改既有实现口径，也不把故事 `status` 手改为 verified。

## Stories

- `us-bench-rubric-config` — 在法 / 政 / 本体三域中分别配置 rubric、prompt、temperature，并能跑一次自愈流水线，以便评测标准按域隔离，改一域不误伤另一域。

## What Changes

1. `scripts/test-bench-stories.mjs` 强化 `us-bench-rubric-config.acc-bench-rubric-1` 与 `acc-bench-rubric-2` 两条可复跑判据，并新增脚本化 MCP 传输辅助（无真实网络）：
   - `acc-bench-rubric-1`：核对 `market-annotations.json` 的 zhiyantai 注解登记 `prompt_create` / `prompt_delete` / `prompt_get` / `self_heal_pipeline_run` 与 `provenance.updatedAt`；在真实临时配置 store 中配置 legal（rubric / temperature / contract_type）与 ontology（另一套配置）；经 `createDomainPrompt` 调 `prompt_create` 创建 `legal_drafting_probe_v1` 并只绑定到 legal 槽（ontology 配置逐字节不变）；再经 `runDomainSelfHeal("legal", { max_iterations: 1 })` 先 `prompt_get` 再 `self_heal_pipeline_run`——断言调用入参取本域 `rubric=contract_sale_v2` / `temperature=0.2` / `contract_type=sale`，回执含 `run_id=9101` / `score=4` / `n_passed=4` / `n_criteria=5` 且带本域 `prompt_name` / `rubric_name` / `temperature`；冲突的 rubric 覆盖在发请求前拒绝且不产生额外 MCP 调用。
   - `acc-bench-rubric-2`：用真实临时配置 store 为 legal 与 ontology 分别配置不同 `rubric_name`（`contract_sale_v2` / `dataset-entity-declaration`）；对各域调 `pipelineListForDomain`（真实客户端经脚本化 MCP 调 `pipeline_list`）——断言 legal 命中 2 条（id 9301/9302）、ontology 命中 1 条（id 9304），每条批次 `rubric_name` 均等于该域配置，ontology 不混入 legal 批次，legal 显式本域错 rubric 列 `mismatched_count=1`，两域 `isolation_ok=true`；把 legal 改成与 ontology 同 `rubric_name` 后如实标 `shared_rubric_with=["ontology"]` 且 `isolation_ok=false`；对 2026-12-28 实读 `pipeline_list`（6 条均无 domain 字段）legal 命中 6 条、ontology 0 条。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 声明（`us-bench-rubric-config.acc-bench-rubric-1` / `acc-bench-rubric-2`），target 指向 `node scripts/test-bench-stories.mjs --story us-bench-rubric-config --scenario <id>`，expect 为 `pass`。
3. 新增 `specs/bench-rubric-config-evidence/spec.md` 规格增量：锁定两场景判据口径、按域配置隔离与 self-heal / pipeline_list 行为，以及声明/蓝图双侧登记。
4. `product-blueprints/bench.yaml`：为 `us-bench-rubric-config` 登记 `links.changes: [bench-rubric-config-evidence]`，version 8→9、updated 2026-12-29 并追加 history v9；故事正文、验收文本与 `status: draft` 保持不变（不手改 verified）。

## 判据口径

- `node scripts/test-bench-stories.mjs --story us-bench-rubric-config --scenario acc-bench-rubric-1` → `pass us-bench-rubric-config.acc-bench-rubric-1: ...`（exit 0）。
- `node scripts/test-bench-stories.mjs --story us-bench-rubric-config --scenario acc-bench-rubric-2` → `pass us-bench-rubric-config.acc-bench-rubric-2: ...`（exit 0）。
- `node --test test/bench-rubric-config.test.mjs` → 全绿（24/24）。
- `node scripts/check-story-acceptance-decl.mjs bench-rubric-config-evidence` → `2 scenario declaration(s) valid`。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → `OK — 10 story(ies), version 9`。
- `openspec validate bench-rubric-config-evidence --strict` → valid。

## Non-goals

- 不改 `lib/bench-rubric-config.js`、`lib/bench-rubric-config-store.js`、`lib/bench-pipeline-client.js`、`server/bench-ops-mcp.js` 的既有实现口径；
- 不联网调用真实 law-bench / 知验台 MCP，不伪造真实写面回执（夹具显式标注 `synthetic-contract-shape` / `not_a_receipt`）；
- 不改 `product-blueprints/bench.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）与既有故事/验收正文；
- 不重复实现其他 bench 故事。

## Impact

- 测试：`scripts/test-bench-stories.mjs`（强化 2 条场景判据 + 脚本化 MCP 辅助，既有 bench 场景判据保持通过）。
- 文档/规格：`openspec/changes/bench-rubric-config-evidence/*`、`product-blueprints/bench.yaml`（links + version 8→9 + history v9）。
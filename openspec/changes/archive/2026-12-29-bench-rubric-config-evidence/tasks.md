# Tasks

## 1. 故事证据载体

- [x] 1.1 复核既有实现与探针：`lib/bench-rubric-config.js`（按域配置校验/合并/缺失字段/self-heal 入参构造与回执归一化/pipeline_list 按域归属）、`lib/bench-rubric-config-store.js`（一域一槽原子落盘、损坏 fail-closed、prompt 绑定/解除只改本域）、`lib/bench-pipeline-client.js`（`createDomainPrompt` / `runDomainSelfHeal` / `pipelineListForDomain` 经 `prompt_create` / `prompt_get` / `self_heal_pipeline_run` / `pipeline_list`）、`server/bench-ops-mcp.js`（7 个域级工具）与 `test/bench-rubric-config.test.mjs`（24 条单测）均已落地
- [x] 1.2 强化 `scripts/test-bench-stories.mjs` 的 `us-bench-rubric-config.acc-bench-rubric-1/2` 两条可复跑判据并新增脚本化 MCP 传输辅助：现场经真实临时配置 store 落盘，驱动真实域级客户端（`createDomainPrompt` → `runDomainSelfHeal`；两域 `pipelineListForDomain`），断言 prompt_create 只绑定本域、self_heal 入参取本域 rubric/temperature/contract_type 且回执含 run_id/score/n_passed/n_criteria、冲突覆盖发请求前拒绝、两域 pipeline_list 批次 rubric_name 与本域配置一致且不串配置、同 rubric 标 isolation_ok=false、2026-12-28 实读 pipeline_list 6 条仅归 legal
- [x] 1.3 新增 `acceptance.yaml`，以 `command-succeeds` 绑定两条场景到 `node scripts/test-bench-stories.mjs --story us-bench-rubric-config --scenario acc-bench-rubric-1|2`，expect `pass`（覆盖该故事全部 2 条 Given/When/Then 场景）
- [x] 1.4 新增 `specs/bench-rubric-config-evidence/spec.md` 规格增量（两场景口径 + 按域配置隔离 + self-heal 入参与回执四字段 + pipeline_list 按域归属与 isolation/mismatched 规则 + 声明/蓝图双侧登记）
- [x] 1.5 `product-blueprints/bench.yaml` 为 `us-bench-rubric-config` 登记 `links.changes: [bench-rubric-config-evidence]`，version 8→9、updated 2026-12-29 并追加 history v9（故事正文、验收文本与 `status: draft` 保持不变）

## 2. 验证

- [x] 2.1 `node scripts/test-bench-stories.mjs --story us-bench-rubric-config --scenario acc-bench-rubric-1` → pass（exit 0）：legal 经 prompt_create 建 legal_drafting_probe_v1 并绑定本域，self_heal_pipeline_run 入参 rubric=contract_sale_v2 temperature=0.2 → run_id=9101 score=4 n_passed=4 n_criteria=5；ontology 配置未被改动，冲突覆盖在发请求前拒绝
- [x] 2.2 `node scripts/test-bench-stories.mjs --story us-bench-rubric-config --scenario acc-bench-rubric-2` → pass（exit 0）：legal(rubric=contract_sale_v2) 2 条 / ontology(rubric=dataset-entity-declaration) 1 条，批次 rubric_name 均等于各域配置；显式错 rubric 列 mismatched=1，同 rubric 负例 isolation_ok=false；2026-12-28 只读 pipeline_list 6 条仅归 legal、ontology 0 条
- [x] 2.3 `node --test test/bench-rubric-config.test.mjs` → tests 24 / pass 24 / fail 0（临时软链主仓 node_modules 运行后已删除）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs bench-rubric-config-evidence` → `2 scenario declaration(s) valid`（exit 0）
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml` → `product-blueprints/bench.yaml: OK — 10 story(ies), version 9；✔ strict 通过`（exit 0）
- [x] 2.6 `openspec validate bench-rubric-config-evidence --strict` → `Change 'bench-rubric-config-evidence' is valid`（exit 0）
- [x] 2.7 `node scripts/openspec-ensure-purpose.mjs --root . --change bench-rubric-config-evidence` → `已在 delta spec 带 Purpose`（exit 0）
- [x] 2.8 全部 14 条 bench 场景探针（mcp-1/2、addr-1/2、pv-1/2、q-1/2、units-1/2、ve-1/2、rubric-1/2）exit 0；`git diff --check` 通过；biome check `scripts/test-bench-stories.mjs` 0 error / 0 warning；变更摘要对象实例经 `validateObjectDocument` 校验有效

## Workflow follow-up

- 归档时把 `specs/bench-rubric-config-evidence/spec.md` 合并进 `openspec/specs/bench-rubric-config-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-bench-rubric-config` 的 `status` 保持 `draft`，本 change 不手改蓝图状态；真实线上 `prompt_create` / `self_heal_pipeline_run` 写面回执仍待凭据部署后验证。
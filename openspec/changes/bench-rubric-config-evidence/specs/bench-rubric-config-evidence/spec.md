# bench-rubric-config-evidence Specification

## Purpose

锁定 bench 蓝图 `us-bench-rubric-config`（按域管理评测配置）的故事证据口径：以本仓 `lib/bench-rubric-config.js`、`lib/bench-rubric-config-store.js`、`lib/bench-pipeline-client.js` 的真实执行结果（真实临时配置文件落盘 + 域级客户端经脚本化 MCP 传输）为证据源，判定「某域创建 prompt 后跑 self_heal_pipeline_run 按该域 rubric 与 prompt 评测并返回 run_id / score / n_passed / n_criteria」与「两域配置不同 rubric_name 时各域 pipeline_list 返回批次 rubric_name 与该域配置一致、域间不串配置」两条验收场景，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 按域配置按槽位隔离，prompt_create 只绑定本域

配置 store SHALL 为 legal / gov / ontology 各保留一个独立槽位（`BENCH_DOMAIN_CONFIG`，缺省 `~/.facet/bench-domain-config.json`，schema `bench-domain-config-store/v1`），更新一域 MUST NOT 改写其它域槽位；缺字段（rubric_name / prompt_name / temperature / contract_type）的配置 MUST 在发起 `self_heal_pipeline_run` 前拒绝；`createDomainPrompt` 经 `prompt_create` 创建 prompt 后 MUST 只把该域槽位的 prompt 绑定写回 store。

#### Scenario: 某域创建 prompt 只绑定本域且不误伤另一域（acc-bench-rubric-1）

- **GIVEN** 2026-12-28 只读 zhiyantai 注解登记 `prompt_create` / `prompt_delete` / `prompt_get` / `self_heal_pipeline_run`（`provenance.updatedAt=2026-11-02`）；真实临时配置 store 中 legal 已配 `rubric_name=contract_sale_v2` / `temperature=0.2` / `contract_type=sale`，ontology 已配 `rubric_name=dataset-entity-declaration` / `prompt_name=ontology_p1` / `temperature=0` / `contract_type=dataset`
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-rubric-config --scenario acc-bench-rubric-1`
- **THEN** 退出 0 并输出 `pass us-bench-rubric-config.acc-bench-rubric-1`：`createDomainPrompt` 只调用一次 `prompt_create`（name=`legal_drafting_probe_v1`），`created.config.domain=legal`、`prompt_name=legal_drafting_probe_v1`、`configured=true`，落盘后 `getDomainEvalConfig("legal")` 读回 `prompt_name` 且缺字段为空，ontology 配置 JSON 逐字节不变

### Requirement: self_heal_pipeline_run 取本域 rubric / prompt / temperature 并返回四字段回执

`runDomainSelfHeal(domain, args)` SHALL 先经 `prompt_get` 确认该域配置的 prompt 存在（缺失且配置带正文时经 `prompt_create` 补齐），再以该域配置的 `rubric` / `temperature` / `contract_type` 调用 `self_heal_pipeline_run`；调用方传入与配置冲突的 rubric / temperature / contract_type 覆盖 MUST 在发请求前拒绝；回执 MUST 归一化出 `run_id`、`score`、`n_passed`、`n_criteria` 并带该域 `prompt_name` / `rubric_name` / `temperature`。

#### Scenario: 自愈流水线按该域 rubric 与 prompt 评测并返回 run_id / score / n_passed / n_criteria（acc-bench-rubric-1）

- **GIVEN** legal 域经 `prompt_create` 绑定 `legal_drafting_probe_v1` 且配置 `contract_sale_v2` / `0.2` / `sale`
- **WHEN** 对 legal 调 `runDomainSelfHeal("legal", { max_iterations: 1 })`（脚本化 MCP 传输返回合成契约样例回执）
- **THEN** 工具调用序列为 `prompt_get` → `self_heal_pipeline_run`，入参恰为 `{ contract_type: "sale", rubric: "contract_sale_v2", temperature: 0.2, max_iterations: 1 }`；回执 `run_id=9101`、`score=4`、`n_passed=4`、`n_criteria=5`、`rubric_name=contract_sale_v2`、`prompt_name=legal_drafting_probe_v1`、`temperature=0.2`、`domain=legal`；冲突覆盖 `{ rubric: "other_rubric" }` 被拒且不产生额外 MCP 调用

### Requirement: 两域配置不同 rubric_name 时 pipeline_list 批次按域归属不串配置

`pipelineListForDomain(domain)` SHALL 以该域配置的 `rubric_name` 归属 `pipeline_list` 行：行带显式 domain 时以显式 domain 为准且其它域行不进入本域；无 domain 字段时仅 `rubric_name` 等于本域配置的行进入本域；显式属于本域但 `rubric_name` 不一致的行 MUST 列入 `mismatched` 而不是混入 `batches`；两域配置同一 `rubric_name` 时 MUST 标 `shared_rubric_with` 且 `isolation_ok=false`；本域未配 `rubric_name` 时 MUST 在调用 `pipeline_list` 前拒绝。

#### Scenario: legal 与 ontology 各取本域 rubric 批次、互不串配置（acc-bench-rubric-2）

- **GIVEN** 真实临时配置 store 中 legal 配 `rubric_name=contract_sale_v2`、ontology 配 `rubric_name=dataset-entity-declaration`；2026-12-28 只读 `ruler_list` 各含本域 rubric；合成批次样例 6 行含 legal 2 条 + 1 条显式本域错 rubric + gov/ontology 各条
- **WHEN** 运行 `node scripts/test-bench-stories.mjs --story us-bench-rubric-config --scenario acc-bench-rubric-2`
- **THEN** 退出 0 并输出 `pass us-bench-rubric-config.acc-bench-rubric-2`：两次 `pipeline_list` 调用（`limit=20` / `limit=10`）；legal 返回 2 条（id 9301/9302）且每条 `rubric_name=contract_sale_v2`、`mismatched_count=1`、`isolation_ok=true`；ontology 返回 1 条（id 9304）且 `rubric_name=dataset-entity-declaration`、不混入 `contract_sale_v2`、`isolation_ok=true`；legal 改为与 ontology 同 rubric 后 `shared_rubric_with=["ontology"]` 且 `isolation_ok=false`；对 2026-12-28 实读 `pipeline_list`（6 条均无 domain 字段）legal 命中 6 条、ontology 0 条

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-rubric-config-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/bench.yaml` 的 `us-bench-rubric-config` MUST 在 `links.changes` 登记 `bench-rubric-config-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-rubric-config-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench.yaml`
- **THEN** 前者输出 `bench-rubric-config-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench.yaml: OK — 10 story(ies), version 9`（exit 0）
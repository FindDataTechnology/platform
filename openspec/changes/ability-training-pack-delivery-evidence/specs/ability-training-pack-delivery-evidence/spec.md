# ability-training-pack-delivery-evidence Specification

## Purpose

锁定 `ability-training` 蓝图 `us-ability-training-pack-delivery` 两条验收场景的证据口径：`model-training` Pack 的交付面必须同时具备可校验的 manifest/技能/Toolkit/记忆配方/版本化本体/管理看板、`builtin-capabilities` 与注解注册、`doubao` ACP 的原生 stdio MCP 挂载与 allowlist，以及内置 MCP 工具在真实调用面的本体校验、记忆配方查询与 CLI 白名单边界。证据为只读可复跑探针，不写库、不调用 GPU、不修改训练内核。

## ADDED Requirements

### Requirement: acc-ability-training-pack-delivery-1 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-pack-delivery --scenario acc-ability-training-pack-delivery-1` SHALL 核验 Pack 清单、技能、Toolkit、记忆配置、本体、记忆配方、看板、builtin 注册与 `doubao` ACP 的 `packMcpPlan` 本地 stdio 挂载。

#### Scenario: Pack 交付资产、看板与内置 MCP 挂载契约全部通过

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-pack-delivery --scenario acc-ability-training-pack-delivery-1`
- **THEN** 退出 0 并输出 `pass us-ability-training-pack-delivery.acc-ability-training-pack-delivery-1`：`packs/model-training/manifest.json` 通过共享 `validatePackManifest` 与 `validateCapabilityDeclarations` 且含 10 个 `abilityRefs`、4 个技能（内联内容与磁盘逐字一致）、2 个 MCP server（`fd-memory` 8 tools / `model-training` 5 tools）、3 个 Toolkit（`training-loop`/`training-memory`/`training-ontology`，仅引用已声明 server）、memory 配置（`store.home=member`、`read.scope=own+shared`、`read.budget=1200`、`write.authority=private`、`process.distill=on`）；本体 schema=`model-training-ontology/1`、version=`1.0.0`、8 实体/11 关系/10 事件且 `event_contract.write_gate=validate_event`；记忆配方 schema=`model-training-memory-recipe/1`、五类有类型记忆与四个场景配方；dashboard 内联 HTML 与磁盘一致并含 `toolkits`/`memory`/`ontology` 章节与 live bridge 标记；`model-training` 在 `builtin-capabilities.json` 与 `builtin-annotations.json` 注册且注解覆盖 5 个工具；`packMcpPlan(harness=doubao)` 挂载 `model-training` 原生 stdio 行（脚本路径以 `server/model-training-mcp.js` 结尾）并注入 5 工具 `FACET_PACK_ALLOW_TOOLS`

### Requirement: acc-ability-training-pack-delivery-2 证据

`scripts/test-ability-training-stories.mjs --story us-ability-training-pack-delivery --scenario acc-ability-training-pack-delivery-2` SHALL 通过 `server/model-training-mcp.js` 的 `runTool` 核验 5 个工具、本体查询/校验、记忆配方查询、allowlist 与 CLI 白名单边界。

#### Scenario: MCP 工具、本体校验、记忆配方与 CLI 白名单边界全部通过

- **WHEN** 运行 `node scripts/test-ability-training-stories.mjs --story us-ability-training-pack-delivery --scenario acc-ability-training-pack-delivery-2`
- **THEN** 退出 0 并输出 `pass us-ability-training-pack-delivery.acc-ability-training-pack-delivery-2`：工具面恰好 5 个工具、白名单 CLI 子命令 19 个；`model_training_toolkit_info` 返回 Pack `model-training@1.0.0`、3 个 Toolkit、本体 8/11/10 与 `write_gate=validate_event`；`model_training_ontology` 可返回 `event_contract`；`model_training_ontology_validate` 对合法 `training_job` 返回 `ok=true`、对缺 `package_id`/`seed` 返回 `required` 错误，对合法 `dataset_exported` 事件返回 `ok=true`、对非法事件分别报 `not_in_closed_set` / `invalid_iso8601` / `bad_prefix`；`model_training_memory_recipe` 返回五类类型与四个配方并可单查 `decision_memory`；`FACET_PACK_ALLOW_TOOLS` 拒绝未授权工具返回 `TOOL_NOT_ALLOWED`；`model_training_cli` 拒绝非白名单命令返回 `CLI_COMMAND_NOT_ALLOWED`，白名单 `adapter-status` 经注入 `cliRunner` 桩原样传递 `command`/`args` 并返回其输出

### Requirement: 声明与蓝图双侧登记

`openspec/changes/ability-training-pack-delivery-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景；`product-blueprints/ability-training.yaml` 的 `us-ability-training-pack-delivery` MUST 在 `links.changes` 登记本 change 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-training-pack-delivery-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml`
- **THEN** 前者输出 `2 scenario declaration(s) valid`（exit 0），后者 strict 通过且故事 `status` 仍为 `draft`
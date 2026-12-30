---
lane: fix
stories:
  - us-ability-training-pack-delivery
---

# Change: ability-training-pack-delivery-evidence

## Why

模型训练 Pack 的交付面已补齐并已进入 `origin/main` `6c8a29f560`：`packs/model-training` 现在包含 4 个技能、3 个 Toolkit（`training-loop` / `training-memory` / `training-ontology`）、基于永忆 `fd-memory` 的五类有类型记忆与四个场景配方、版本化领域本体（8 实体 / 11 关系 / 10 事件 + `event_contract.write_gate=validate_event`），以及内置 stdio MCP 服务 `server/model-training-mcp.js`（5 个工具，19 个白名单 CLI 子命令）。同时 `facet/cli/facet.js` 已将 platform-only builtin MCP 解析为本地 stdio 行并在会话中注入 `FACET_PACK_ALLOW_TOOLS`，管理看板与 `builtin-capabilities` / `builtin-annotations` 已同步。

此前 `ability-training` 蓝图只覆盖训练数据供应链与训练/评估/注册闭环，没有登记 Pack 交付面（Toolkit、记忆方案、本体、技能、看板与内置 MCP 挂载）这个用户可见层；也没有对应的场景探针与活跃 evidence change。本 change 把该交付面登记为蓝图故事 `us-ability-training-pack-delivery`，补齐双侧登记与可复跑场景证据，防止后续改动让 Pack 能力悄悄回退。

## Stories

- `us-ability-training-pack-delivery` — 作为 r-training-engineer，希望通过可安装的 `model-training` Pack 获得训练闭环/记忆/本体三个 Toolkit、四份技能和可见管理看板，并在会话中实际挂载内置 stdio MCP 工具，用本体校验训练产物与事件、用记忆配方约束永忆读写，使模型训练能力不只是源码契约，而是有可安装 Pack、可见看板、可调用工具、有类型记忆与本体护栏的完整交付面。

## What Changes

1. 在 `scripts/test-ability-training-stories.mjs` 新增 `us-ability-training-pack-delivery` 两条只读场景探针（不写库、不改上游仓、不写 obs-training-exports；两条探针不依赖上游 Python/导出根目录）：
   - `acc-ability-training-pack-delivery-1`：校验 `packs/model-training/manifest.json` 通过共享 `validatePackManifest` 与 `validateCapabilityDeclarations`，含 10 个 `abilityRefs`、4 个技能（内联内容与磁盘逐字一致）、3 个 Toolkit（仅引用已声明 MCP server）、memory 配置（`member` / `own+shared` / `1200` / `private` / `distill=on`）；本体 `model-training-ontology/1` v1.0.0 为 8 实体 / 11 关系 / 10 事件且 `write_gate=validate_event`；记忆配方含五类有类型记忆与四个场景配方；dashboard 内联 HTML 与磁盘一致且含 `toolkits`/`memory`/`ontology` 章节与 live bridge 标记；`model-training` 在 `builtin-capabilities.json` 与 `builtin-annotations.json` 注册且注解覆盖 5 个工具；`packMcpPlan(harness=doubao)` 挂载 `model-training` 原生 stdio 行（指向 `server/model-training-mcp.js`）并注入 5 工具 `FACET_PACK_ALLOW_TOOLS`。
   - `acc-ability-training-pack-delivery-2`：通过 `server/model-training-mcp.js` 的 `runTool` 校验 5 个 MCP 工具与 19 个白名单 CLI 子命令；`toolkit_info` 返回 Pack 1.0.0 / 3 Toolkit / 本体 8-11-10 / `write_gate=validate_event`；`ontology` 查询返回 `event_contract`；本体校验接受合法 `training_job`、拒绝缺 `package_id`/`seed` 的作业，接受合法 `dataset_exported` 事件、拒绝非法 `event_type`/`occurred_at`/`external_key` 并给出具名原因；`memory_recipe` 返回五类类型与四个配方并可单查 `decision_memory`；`FACET_PACK_ALLOW_TOOLS` 拒绝未授权工具返回 `TOOL_NOT_ALLOWED`；`model_training_cli` 拒绝非白名单命令返回 `CLI_COMMAND_NOT_ALLOWED`，白名单 `adapter-status` 经注入的 `cliRunner` 桩原样传递 argv 并返回结果。
2. 新增 `acceptance.yaml`（2 条 `command-succeeds`）、`specs/ability-training-pack-delivery-evidence/spec.md` 与 `tasks.md`。
3. `product-blueprints/ability-training.yaml`：新增 O8 与 `us-ability-training-pack-delivery`（`links.changes: [ability-training-pack-delivery-evidence]`、`status: draft`），蓝图 `version` 9→10、`updated: 2026-12-30`、history 追加 v10 条目；`verified` 由 Tide gate/verdict 按场景证据判定。

## 判据口径（2026-12-30 实测）

- `acc-ability-training-pack-delivery-1` → pass（exit 0）：manifest 共享校验与 capability 声明通过；4 skills 内联=磁盘；3 toolkits 仅引用已声明 server；memory 配置完整；本体 8/11/10 + `validate_event`；配方 5 types/4 recipes；dashboard 25153B 内联=磁盘且含三章节 + live bridge；builtin + 5 工具中英文注解在位；`packMcpPlan(doubao)` 挂载 `model-training` stdio 行与 5 工具 allowlist。
- `acc-ability-training-pack-delivery-2` → pass（exit 0）：5 个工具、`toolkit_info`、`event_contract` 查询、合法/缺字段 `training_job` 校验、合法/非法事件校验（`not_in_closed_set` / `invalid_iso8601` / `bad_prefix`）、`memory_recipe` 5 类与 `decision_memory`、allowlist 拒绝 `TOOL_NOT_ALLOWED`、非法 CLI 拒绝 `CLI_COMMAND_NOT_ALLOWED`、`adapter-status` 桩原样传参全部通过。
- 配套回归：`node --test test/model-training-pack.test.mjs` 9/9 pass；`node scripts/check-builtin-inventory.mjs` PASS；`node --test facet/cli/acp-pack-context.test.mjs` 15/15 pass。

## Non-goals

- 不新增训练逻辑或模型权重；不修改 `server/model-training-mcp.js`、`facet/cli/facet.js` 或 Pack 资产语义（本 change 只补蓝图、change 载体与场景探针）。
- 不运行真实 GPU 训练/真实推理权重加载；不把 fixture adapter 当作真实模型结论。
- 不把故事 `status` 手改为 `verified`；不自动归档本 change；不改历史归档或台账。

## Impact

- 脚本：`scripts/test-ability-training-stories.mjs`（新增两条只读场景探针并豁免其对外部上游 Python/导出目录的依赖）。
- 文档/规格：`openspec/changes/ability-training-pack-delivery-evidence/*`、`product-blueprints/ability-training.yaml`（version 10）。
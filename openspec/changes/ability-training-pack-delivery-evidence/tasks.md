# Tasks

## 1. 场景证据与声明

- [x] 1.1 新增 `scripts/test-ability-training-stories.mjs` 的 `us-ability-training-pack-delivery.acc-ability-training-pack-delivery-1` 只读探针：校验 `packs/model-training/manifest.json` 共享校验、10 abilityRefs、4 技能内联=磁盘、3 Toolkit 与 MCP 引用、memory 配置、本体 8/11/10 + `validate_event`、记忆配方 5 类型/4 配方、dashboard 25153B 内联=磁盘与三章节 + live bridge、builtin + 5 工具注解、`packMcpPlan(doubao)` stdio 挂载与 5 工具 allowlist
- [x] 1.2 新增 `us-ability-training-pack-delivery.acc-ability-training-pack-delivery-2`：`runTool` 校验 5 个 MCP 工具 / 19 个白名单 CLI 子命令、`toolkit_info`、`event_contract` 查询、合法/缺字段 `training_job` 与合法/非法事件校验、`memory_recipe` 5 类型/4 配方与 `decision_memory` 单查、allowlist 拒绝 `TOOL_NOT_ALLOWED`、非法 CLI 拒绝 `CLI_COMMAND_NOT_ALLOWED`、`adapter-status` 经 `cliRunner` 桩原样传参
- [x] 1.3 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明（target 指向上述两条只读探针命令，`expect: "pass"`）
- [x] 1.4 新增 `specs/ability-training-pack-delivery-evidence/spec.md` 与本 `tasks.md`

## 2. 蓝图载体登记

- [x] 2.1 `product-blueprints/ability-training.yaml`：新增 O8 与 `us-ability-training-pack-delivery`（`links.changes: [ability-training-pack-delivery-evidence]`、`status: draft`）；蓝图 `version` 9→10、`updated: 2026-12-30`、history 追加 v10 条目

## 3. 验证（2026-12-30 实测）

- [x] 3.1 `node scripts/test-ability-training-stories.mjs --story us-ability-training-pack-delivery --scenario acc-ability-training-pack-delivery-1` → `pass us-ability-training-pack-delivery.acc-ability-training-pack-delivery-1`（exit 0）
- [x] 3.2 `node scripts/test-ability-training-stories.mjs --story us-ability-training-pack-delivery --scenario acc-ability-training-pack-delivery-2` → `pass us-ability-training-pack-delivery.acc-ability-training-pack-delivery-2`（exit 0）
- [x] 3.3 `node --test test/model-training-pack.test.mjs` → `9/9 pass`（exit 0）
- [x] 3.4 `node scripts/check-builtin-inventory.mjs` → `PASS`（exit 0）
- [x] 3.5 `node --test facet/cli/acp-pack-context.test.mjs` → `15/15 pass`（exit 0）
- [x] 3.6 `node scripts/check-story-acceptance-decl.mjs ability-training-pack-delivery-evidence` → `ability-training-pack-delivery-evidence: 2 scenario declaration(s) valid`（exit 0）
- [x] 3.7 `/opt/homebrew/bin/openspec validate ability-training-pack-delivery-evidence --strict` → `Change 'ability-training-pack-delivery-evidence' is valid`（exit 0）
- [x] 3.8 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-training.yaml` → `product-blueprints/ability-training.yaml: OK — 15 story(ies), version 10` + `✔ strict 通过`（exit 0）
- [x] 3.9 `git diff --check` → exit 0（无输出）

## Workflow follow-up

- 归档时把 `specs/ability-training-pack-delivery-evidence/spec.md` 合并进 `openspec/specs/ability-training-pack-delivery-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 模型训练 Pack 的后续真实 GPU 训练闭环仍按蓝图既有边界在外部资源具备后补 live 证据；本 change 不覆盖真实权重产出。
- `us-ability-training-pack-delivery` 的 `status` 保持 `draft`，本 change 不手改蓝图状态、不自动归档。
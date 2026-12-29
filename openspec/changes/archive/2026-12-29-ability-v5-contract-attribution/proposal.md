# Change: ability-v5-contract-attribution

## Why

v4 的健康报告只能把契约事件聚合到 ability 维度，因为 `ability_contract_events` 仅保存 `ability_ids`，丢失了运行时已经持有的版本（与 digest）。本次迭代补齐契约事件的版本归因：事件存储逐条目 version、查询可按版本过滤、健康报告按版本拆分契约统计，并兼容旧库迁移与历史无版本事件。

## What Changes

1. **Schema 与迁移**：`ability_contract_events` 增加 `ability_entries TEXT`；`initSchema` 检测旧表并 `ALTER TABLE` 添加列，旧事件可读。
2. **Store**：`recordContractEvent` 写 `abilityEntries`（`[{ id, version, digest }]`）并保留 `abilities` 兼容字段；`listContractEvents` 支持 `version` 过滤且要求同一条目匹配 `abilityId` + `version`。
3. **健康报告**：`getAbilityHealth` 输出 `versions[].contract` 与顶层 `contract.unattributed`；逐版本事件之和 + unattributed = 顶层事件数。
4. **HTTP / CLI / 客户端**：`GET /api/abilities/contract-events` 支持 `version=`（别名 `abilityVersion=`）；新增 `facet ability events`；客户端事件类型与查询增加版本归因。
5. **可见面与文档**：`#/abilities` 健康面板逐版本显示契约通过数、提示无版本归因事件；五语言 locale；更新 `docs/ability-layer.md` 与主 spec。

## Non-goals

- 不改变运行时契约判定逻辑或阻断行为；
- 不为历史事件猜测版本，只标记 `unattributed`；
- 不部署线上。

## Impact

- 新增：`openspec/specs/ability-contract-attribution/spec.md`、`openspec/changes/archive/2026-12-29-ability-v5-contract-attribution/*`
- 修改：`lib/{ability-store.js,ability-store.test.js}`、`facet/ability-routes.js`、`test/ability-v2-rbac.test.mjs`、`facet/cli/{ability-commands.mjs,ability-commands.test.mjs,facet.js}`、`web/src/lib/{abilities-client.ts,abilities-client.test.mjs}`、`web/src/components/domain/AbilityCatalogView.tsx`、五语言 locale、`docs/ability-layer.md`

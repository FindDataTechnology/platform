# Proposal

## Why

舰队模板重装（同一 pack 出了新版本）今天在 `server/fleet-provisioner.js:59-62` 只是**去重返回旧舰队**：`findFleetByTemplate` 命中即 `{deduped:true}`，新模板一个字段都不落地。cockpit 的 `templateNotice` 因此永远停在「有新版本」提示（`server/routes/fleets.js:562-575`，注释明写 *notice only — never a migration*），用户没有任何升级入口；想拿到新版只能删掉整支舰队重建，**重建会丢掉用户自建岗与手工改过的配置**（岗位 id 全变、自建成员消失、编排边被模板覆盖）。结果是「模板可升级」只存在于提示文案里，实际升级=推倒重来=丢定制化。

## What Changes

- **新增就地合并升级** `upgradeFleetFromTemplate`（`server/fleet-provisioner.js`）：模板成员按锚点匹配现役岗位，**保留岗位 id**，只重写模板定义字段（title/parent/target/kpiSlots、模板声明的 cadence 且保留用户的启用/暂停位、模板真正声明的运行时维度）。模板未声明的运行时维度（null = 继承）不覆盖用户手工值。
- **保留用户自建岗**：没有模板锚点、且模板里不存在的岗位**原样保留**（id、标题、目标、配置都不动）。
- **新增模板岗位落地**：新模板多出来的成员被创建（born paused，不自动跑）。
- **旧舰队回落匹配**：为现役岗位持久化 `source_ref` 模板锚点（`fleet_members` 新可空列，自动迁移）；引入锚点前建的旧舰队按 `(targetKind,targetId)` 回落到目标匹配并补写锚点，**不会因升级把每个岗位都复制一份**。
- **触发面**：`POST /api/fleets/from-template` 在 pack 新版本重装时走合并升级（返回 200 + `upgraded:true`），同版本仍是原来的去重（`deduped:true`）。版本戳随升级前移，cockpit 的「有新版本」提示据此清除。
- **编导段不重写**：升级不覆盖 owner 事后手改的 orchestration（定制化优先；首装时已落过初版）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `agent-fleet-templates` 的「模板升级保留用户定制」行为，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/fleet-provisioner.js`：抽出共享的逐岗解析（`targetFor` / `parseTemplateInput` / `resolveTemplateMembers`），新增 `upgradeFleetFromTemplate`，provision 写 `sourceRef`。
- `server/routes/fleets-db.js`：`fleet_members.source_ref` 列（可空、自动迁移）、`createMember`/`updateMember`/`deserializeMember` 贯通锚点。
- `server/routes/fleets.js`：`from-template` 的 200/201 口径覆盖升级。
- 影响人群：升级过舰队模板的所有 owner；自建岗与手工配置从「升级即丢」变为「升级即保留」。
- 测试：`scripts/test-fleet-templates.mjs` 新增红绿对照（自建岗升级后保留、id 不变、旧舰队按目标回落不复制）。

**Non-goals**：不改 fresh provision 的 born-paused 语义、逐岗降级/唯一岗冲突规则、参数槽解析；升级不重写 orchestration，也不回收「新模板里已删除的旧岗位」（保留优先于删除）。

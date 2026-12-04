# Tasks

## 1. 岗位锚点

- [x] 1.1 `server/routes/fleets-db.js`：`fleet_members` 增加可空 `source_ref` 列（自动迁移），`createMember` 写入、`updateMember` 可补写、`deserializeMember` 读回。
- [x] 1.2 `server/fleet-provisioner.js`：首装 `createMember` 带 `sourceRef: ref`。验证：新装舰队的每个模板岗位读面都有 `sourceRef`。

## 2. 就地合并升级

- [x] 2.1 抽出共享逐岗解析（`targetFor` / `parseTemplateInput` / `resolveTemplateMembers`），provision 与 upgrade 同一口径；升级时把已匹配岗位从自身唯一岗检查中排除（`findPostByTarget({excludeMemberId})`）。
- [x] 2.2 新增 `upgradeFleetFromTemplate`：按 `sourceRef` 匹配，旧舰队回落 `(targetKind,targetId)` 匹配；匹配岗**保留 id**，只更新模板定义字段（title/parent/target/kpiSlots、模板声明的 cadence 保留 `enabled`、模板非 null 的运行时维度）；模板多出的成员新建（born paused）；用户自建岗原样保留。
- [x] 2.3 升级后前移 `sourceTemplate.version`，cockpit 的 `updateAvailable` 据此清除；**不重写** orchestration。
- [x] 2.4 `POST /api/fleets/from-template`：新版本 → `upgraded`（200）；同版本 → `deduped`（200）；新舰队 → 201。

## 3. 验收

- [x] 3.1 红绿对照（`scripts/test-fleet-templates.mjs`）：先写「v1 建队 + 用户自建岗 + 手工模型 → v2 升级」的用例，在未改实现时跑红，改到绿；断言自建岗保留（id/标题/配置不变）、模板岗 id 不变且标题更新、未声明的运行时值保留、新模板岗落地、无重复岗。
- [x] 3.2 旧舰队回落用例：无锚点旧舰队升级按目标匹配、补写锚点、目标岗不复制、用户岗保留。
- [x] 3.3 `node --test scripts/test-fleet-templates.mjs` 全绿（26/26），`openspec validate upgrade-fleet-template --strict` 通过。

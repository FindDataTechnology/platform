# Tasks

## 1. 交配锚与共用解析

- [x] 1.1 实例化时把 `memberRefs`（模板 `ref` → 新建岗位 id）写入舰队的 `sourceTemplate` JSON（既有列，无数据库迁移）。验证：新装舰队 `sourceTemplate.memberRefs` 完整，`findFleetByTemplate` 仍只读 `packId`。
- [x] 1.2 `server/fleet-provisioner.js` 抽出共享的逐成员目标解析（`targetFor` / `parseTemplateInput` / `resolveMemberTargets`），实例化与升级共用同一降级/唯一岗冲突纪律。

## 2. 显式合并式升级

- [x] 2.1 新增 `upgradeFleetFromTemplate`：按 `sourceTemplate.memberRefs` 精确匹配；旧舰队无该键时按「标题唯一命中」再按「目标 kind+id 唯一命中」回退；匹配不到的现役岗位一律保留。
- [x] 2.2 命中岗位**保留 id 与 target**（目标不自动改派），只更新新模板确有声明的字段：标题始终更新；`kpiSlots` 非空才更新；`cadence` 非 null 才更新且保留现役 `enabled`；`parentRef` 非 null 才改 `parentId`；运行时维度非 null 才更新。
- [x] 2.3 模板新增成员按实例化同源规则补建（缺位/唯一岗冲突逐项降级，born paused）；不删除任何现役岗位；不重写 orchestration。
- [x] 2.4 升级后更新 `sourceTemplate.version` 与 `memberRefs`，并 `reconcile`。

## 3. 写面

- [x] 3.1 `POST /api/fleets/:id/upgrade-template`（owner-scoped）：无 `sourceTemplate` → 409；pack 未安装 / 无 fleet 段 → 400；成功 → 200 并如实报告 `updated`/`added`/`preserved`/`missing`/`conflicts`。
- [x] 3.2 驾驶舱「模板有新版」提示本身不触发任何写（仍走原 `templateNotice`，只在显式调用时升级）。

## 4. 验收

- [x] 4.1 红绿对照（`scripts/test-fleet-templates.mjs`）：先写「v1 建队 + 主人新增岗位 + 手工配置 → 显式升级 v2」用例，在未实现升级时跑红，实现后转绿。
- [x] 4.2 覆盖 spec 场景：用户新增岗位保留且 id 不变；模板未声明字段（`model`/`kpiSlots`/`cadence`/`parentRef`）不被清空；目标不自动改派；模板新增岗位补建；无模板来源的舰队被 409 拒绝；旧舰队无锚时按标题/目标回退且不复制。
- [x] 4.3 `node --test scripts/test-fleet-templates.mjs` 全绿（28/28）；`openspec validate upgrade-fleet-template --strict` 通过。

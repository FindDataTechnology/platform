# Design

## 交配锚：ref → memberId

实例化时把 `memberRefs`（模板 `ref` → 新建岗位 id）写进舰队的 `sourceTemplate` JSON（既有列，无迁移）。升级先按这张表精确匹配；旧舰队没有该键时按「岗位标题唯一命中」再按「目标 kind+id 唯一命中」回退。匹配不到即视为主人新增岗位，保留不动。

## 合并字段哨兵

`parseFleetTemplate` 的输出把未声明字段填成 `null`（`kpiSlots` 填成 `[]`）。升级按「非空即模板声明」判定：

- 标题：模板必填，始终更新。
- `kpiSlots`：非空才更新（空数组视为未声明，保留主人槽位）。
- `cadence`：非 null 才更新，并保留现役 `enabled` 位（升级不自动启动回合）。
- `parentRef`：非 null 才改 `parentId`。
- 运行时字段（model/fallbackModel/effort/contextBudget/carrier/inputPolicy/concurrency/workbench）：非 null 才更新。
- `target`：现役岗位不自动改派（主人在岗的人优先于模板声明）。

## 新增与保留

模板里匹配不到的成员走实例化同源的目标解析（降级/唯一岗冲突/暂停出生）。现役里匹配不到的岗位（主人新增、模板已删）一律保留。不删除任何岗位。

## 复用

把实例化器的「逐成员目标解析」和「建岗行载荷」抽成内部函数，实例化与升级共用，避免第二份解析逻辑。升级不触碰 orchestration 段（主人现役编导不被模板覆盖）。

## 写面

`POST /api/fleets/:id/upgrade-template`，owner-scoped（`requireOwnedFleet`）。pack 未安装或无 `fleet` 段、舰队无 `sourceTemplate` 时以 400/409 明确拒绝。成功后更新 `sourceTemplate.version` 与 `memberRefs`，并 `reconcile`。

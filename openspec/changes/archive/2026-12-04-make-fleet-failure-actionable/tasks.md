# Tasks

## 1. 失败聚合可点

- [x] 1.1 定位「失败分组 · 上游 N / 其它 M」与摘要条「失败: K」的渲染处（`FleetCanvas.tsx`/`FleetStructureTree.tsx`/舰队详情头），把它们变成可点控件：点击 → 过滤/滚动到失败成员并高亮。
- [x] 1.2 无失败（failing=0 且无 lastTurnFailed）时不渲染可点聚合或置灰不可点。

## 2. 成员卡 inline 诊断

- [x] 2.1 成员卡在 `lastTurnFailed` / `status==='failing'` 时，inline 显示一行：`t("fleets.diagnosis."+diagnosis.kind)` + `t("fleets.diagnosis.action."+diagnosis.action.op)`（复用既有键）。
- [x] 2.2 加「诊断/修复」按钮 → 打开 `InspectorDrawer` 并聚焦 diagnosis 段（传递初始 focus/expand 参数，若无则简单打开抽屉并定位）。
- [x] 2.3 `diagnosis` 缺失但 `lastErrorKind` 有：显示 lastErrorKind（已有字段），不显示动作按钮（无 action 时不造假按钮）。

## 3. 数据接线

- [x] 3.1 确认成员卡数据里能拿到 `diagnosis`（`InspectorDrawer` 已消费；检查画布/tree 的 member 视图是否带 `diagnosis` 或需从同源补）。缺则从该源补该字段透传（只读）。

## 4. 验收

- [~] 4.1 真机 ego：舰队详情点「失败: 1」/「失败分组」→ 定位到常务岗（failing）并高亮；成员卡上直接见失败原因+建议动作；点「诊断」打开抽屉到 diagnosis 段。前后截图。 （未执行：本地禁 build、无已部署构建；需出片后真机验收。）
- [x] 4.2 负例：`failing=0` 舰队 → 无失败可点聚合/不可点；成员 `lastTurnFailed` 但 `diagnosis.action` 缺 → 显示原因无坏按钮。
- [x] 4.3 回归：非失败成员卡渲染不变；`InspectorDrawer` 原有行为不受影响。
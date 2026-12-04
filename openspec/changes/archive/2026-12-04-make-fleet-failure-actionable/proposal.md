# Proposal

## Why

舰队详情把「失败」作为一个显眼的红聚合摆出来（`失败分组 · 上游 17 / 其它 14`，「失败: 1」`statusCounts`），但**点不动**，真正能处置的失败诊断藏在一个没有提示的「详情」抽屉里。

真机取证（2026-12-04，ego-browser，alldtree 身份，`/fleets/fleet_1792719144128_qap1vx`，10 岗）：

- 失败聚合「失败分组 · 上游 17 / 其它 14 · 共 31」是**不可点**的文本（祖先链 `role=null`、`closest('button,a')=null`）——owner 无法从它抵达失败成员。
- 能处置的诊断在 `web/src/components/fleet/InspectorDrawer.tsx:714-724`：服务端 `fleet-failure-diagnosis` 把 `error_kind` 翻成人话（`fleets.diagnosis.<kind>`）+ 一条 `action`（如重跑/换源）。但每张成员卡只有按钮文案「详情」，**页面没有任何提示**说「失败成员点详情能看原因并修」。
- 结果：owner 看到「失败: 1」「上游 17」这样的红数，却不知道下一步——诊断能力存在（已被 `InspectorDrawer` 实现），但没有从失败聚合到诊断的可发现路径。

这是「能力存在但不可发现」的需求缺口（与 [[surface-trace-failure-reason]] 同族：trace 有原因不渲染，舰队有诊断不可达）。

## What Changes

1. **失败聚合可点**：`失败分组`（`上游/其它`）与摘要条「失败 N」变为可点过滤器——点击后列表只留失败成员（或滚动定位到第一个失败成员并高亮）。
2. **失败成员卡 inline 诊断**：成员卡在 `lastTurnFailed`/`failing` 时，直接在卡上显示一行「失败原因（`diagnosis.kind` 人话）+ 建议动作」+ 一个「诊断/修复」按钮（打开 InspectorDrawer 并聚焦 diagnosis），而不是逼用户先猜「详情」里有东西。
3. **一致词汇**：复用既有 `fleets.diagnosis.*` 与 `diagnosis.action.*`；不改判定语义，只改**可发现性**。

## Impact

- 能力：`agent-fleet-*` 舰队详情/视觉画布、`fleet-failure-diagnosis`。
- 文件：`web/src/components/fleet/`（失败聚合渲染改可点 + 成员卡 inline diagnosis；`FleetCanvas.tsx`/`FleetStructureTree.tsx`/`InspectorDrawer.tsx` 视具体承载面）、locale。
- 真源：诊断数据已由服务端提供（`diagnosis.kind/action/evidence`），不改后端；只在卡上提前暴露一行。取不到 diagnosis 时 fallback 显示 `lastErrorKind`（已有），不编造。
- 风险：低—中——纯前端可发现性。要回归：失败聚合点击真的过滤/定位；非失败成员不被误标；诊断打开后与原 InspectorDrawer 行为一致。
- 负例自证：构造 `failing=0` 的舰队 → 失败聚合不出现或不可点（无失败可跳）；构造成员有 `lastTurnFailed` 但 `diagnosis` 缺 `action` → 卡上显示原因但不显示坏按钮。
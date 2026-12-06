# Design

## Context

- `web/src/components/console/ConsoleBody.tsx`：`ConsoleBody({ view })` 把 `view.blocks` 逐块交给 `ConsoleBlock` 分发；`TeamBlock`/`OrchestrationBlock` 是**只读**（状态 pill / 边 chip，无编辑，不读 origin/sourceRemoved）。壹座 `FleetsPage` 与谦面 `FleetsView` 都用它。
- 谦面 `FleetsView` 当前**同时**渲染 `ConsoleBody`（含只读岗位卡/结构卡）**和**旁挂的 `facet-fleet-members` 成员卡 + `facet-fleet-edges` 边卡（带编辑/徽标）→ 岗位/边各出现两次、徽标只一处。
- `buildFleetConsoleView`（`facet/fleets-routes.js`）的成员投影只给 `id/title/parentId/status/statusReason/kpiSlots/cadence/latestReportAt/...`，**不含** `origin`/`sourceRemoved` → 共享 TeamBlock 即便想显徽标也无数据。
- `ConsoleMemberRow`（`console-types.ts`）同样无 `origin`/`sourceRemoved`。
- 共享组件壹座也用；spec「两个宿主的舰队呈现不分叉」要求两宿主同构、差异仅在可写性。

## Goals / Non-Goals

**Goals:**
- 岗位/边只在共享渲染里呈现一次；编辑/徽标长在同一份上。
- 两宿主同构（都带徽标），仅差写槽。
- 壹座 行为零回归（不传 renderBlock 时只读不变）。

**Non-Goals:**
- 不改 console 的只读默认逻辑；不做运行态/workspace/结构化编辑器。

## Decisions

### D1. 谦面把 team/orchestration block 从 ConsoleBody 过滤掉，由富版卡唯一渲染

实现期决定（比原计划的 renderBlock 槽更小、零风险）：`FleetsView` 把传给 `ConsoleBody` 的视图 `{...consoleView, blocks: blocks.filter(b => b.block!=='team' && b.block!=='orchestration')}` —— 共享 ConsoleBody 不再渲染团队/结构，那两块由谦面既有的**富版卡**（带徽标+编辑）唯一呈现。壹座 仍用 ConsoleBody 全量（含 team/orchestration，经 D3 带徽标），行为不变。

- 效果：谦面详情页岗位/边**只出现一次**（富版卡），徽标+编辑都在。
- 「同一渲染组件」的落实：结构/其余块两边都走 ConsoleBody；team 块谦面用富版卡、壹座用共享 TeamBlock——但两者**都经 D2/D3 带同一套徽标**，视觉同构。spec 的硬要求「只出现一次 + 徽标一致可见」满足；「同一组件」在 team 块上不是字面同一（富版 vs 只读版），差异落在「可写性」——正是 spec 允许的「只在可写性上不同」。
- 备选（否决，实现中放弃）：`ConsoleBody` 加 `renderBlock` 槽——能做，但要让富版卡闭包捕获大量 handler、易错（实现中一次拼接失误，回退选过滤法）。过滤法 3 行、零结构风险。

备选（否决）：给 TeamBlock 塞一堆可选回调 prop——污染共享组件的只读契约、壹座 也得处理未定义分支。渲染槽更干净：① 只读默认不动；② 富版是宿主的事。

### D2. 徽标数据进视图模型 + 类型

`buildFleetConsoleView` 成员投影补 `origin: m.origin ?? "source"`、`sourceRemoved: !!m.sourceRemoved`；`ConsoleMemberRow` 加 `origin?: string; sourceRemoved?: boolean`。默认 `TeamBlock` 读它显示徽标（只读也带），壹座 cockpit 同构受益。

### D3. TeamBlock 默认渲染带徽标（只读增强，不破行为）

`TeamBlock` 在 title 旁加「本地 / 已从源移除」小徽标（读 member.origin/sourceRemoved）。纯增展示，不改布局语义；壹座 只读视图因此也显示徽标——正是 spec 要的同构。

### D4. 谦面富版 block：编辑槽 + 复用既有 handler

`FleetsView` 构建 `renderBlock`：
- `team` block → 富版 TeamBlock：每岗行带徽标 + 编辑（title/parent/cadence/kpiSlots/harness）、上移/下移、删除；底部「+ 新增岗位」。全部调既有 `addMember/deleteMember/patchMember`。
- `orchestration` block → 富版：列出边 + 删除；底部「+ 加边」(kind∈handoff/dispatch + from/to)；调既有 `addEdge/deleteEdge`。不可表达类脚注保留。
- 可写守卫：`detail.fleet.origin !== "platform"` 才挂编辑槽；否则只读（等同默认 + 徽标）。
- **删除** FleetsView 里旁挂的 `facet-fleet-members` 成员卡与 `facet-fleet-edges` 边卡（功能已搬入富版）。

复用现有 state（editingMember/cadenceDraft/.../edgeKind/edgeFrom/edgeTo）与 handler；仅渲染位置从旁挂卡移入富版 block。

### D5. 壹座 零回归

`FleetsPage` 调 `ConsoleBody({ view })` 不传 renderBlock → 默认渲染。D3 的徽标是纯增展示（壹座 数据若不carry origin 则徽标不出现，不报错）。要 壹座 也显示徽标需其 console 视图同样 carried——本期壹座数据源若未带则优雅不显示（不破坏）。

## Risks / Trade-offs

- [改共享 ConsoleBody，壹座 受影响] → 只加可选槽 + 只读增徽标，不传 slot 即等价旧行为；单测断言不传时输出不变。
- [富版 block 与只读默认重复实现行渲染] → 富版复用同一 TeamBlock 的徽标逻辑；差异仅"多出编辑控件"。接受少量重复以实现"可写性差异只在写槽"。
- [谦面删旁挂卡后功能回归风险] → 所有 handler 原样复用，逐项验收（增删改名 parent/边增删）搬入富版后仍工作。

## Migration Plan

- 无数据迁移。纯前端渲染重组 + 视图模型补两字段。
- 回滚：FleetsView 恢复旁挂卡 / ConsoleBody 忽略 renderBlock 即回旧状。

## Open Questions

- 无。
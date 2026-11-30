# Design

## Context

`web-design-system` 已产出 `PageShell`（页头 + 过滤条 + 滚动体，标题钉 `text-xl`）、`StatesKit`（Skeleton/EmptyState/ErrorState）、`RouteSkeleton`（镜像 PageShell 间距的懒载占位）。17 个面在用 `PageShell`；16 个绕开，旗舰面全在其中。绕开者各自写页头：`ModelsPage` 是 `mx-auto max-w-4xl p-6` + `text-2xl`，`MeetingRoomPage` 是 `p-4` + `text-base`，`ChatPage`/`FleetsPage` 自己铺满整块、无统一页头。参见 `proposal.md - Why`。

约束：`chat` / `zhiyu/:room` / `agents/studio` / `fleets` 是「整屏画布」，内部有自己的多栏、抽屉、流式滚动——不能被塞进列表页的「页头 + 单一滚动体」骨架，否则会压坏它们的内层布局或双滚动条。这是本设计要解决的核心张力。

## Goals / Non-Goals

**Goals:**
- 一个壳层 API 覆盖两类面：列表/表单型（已有 `PageShell`）与画布型（新增 `full-bleed` 变体）。
- 全站标题刻度唯一：标题 / 分区标题 / micro-label 各一档，页面不得自带字号。
- 旗舰面全部上壳，三态齐备。

**Non-Goals:**
- 不改任何行为、路由、数据契约、权限。
- 不重造壳（收编既有 `PageShell`），不动 token/原语语义。
- 不把画布型面的内部多栏逻辑迁进壳——壳只拥有「页头 + 外框」，内容槽留给页面。
- 不碰在途 `unify-*` / `split-zhiyu-room-monolith`。

## Decisions

- **D1 扩既有 `PageShell`，不新建壳。** 加 `variant?: "default" | "full-bleed"`（默认 `default`，等于今天的 `PageShell`）。理由：`web-design-system` 已把 `PageShell` 定为原语契约；再造一个 `SurfaceShell` 会形成第二个壳，正是本变更要消灭的分叉。替代方案（新组件 + 迁移旧 17 页）成本更高且留两套 API。
- **D2 标题刻度钉死在壳里。** 标题 `text-xl leading-8 tracking-tight`；分区标题 `text-sm font-semibold text-muted-foreground`；micro-label `text-[11px] uppercase tracking-wide`。壳的 props 只收内容，不收字号——页面无法再覆盖档位。理由：实测 33 页散成 4 档，根因是字号是页面自由量。
- **D3 `full-bleed` 变体 = 窄头 + 内容槽。** 页头是一横行：可选返回、标题、状态点、右侧动作；无 `border-b` 重线（用发丝线或留白）；内容槽 `flex-1 min-h-0` **不内建滚动**，由画布页自己决定滚动归属。理由：画布页的双滚动/多栏是功能，不是丑；变体只接管 chrome，不接管布局。
- **D4 迁移顺序：先易后难。** `models` → `dashboard` → `custom-presets` → `trace`（列表/表单，风险低，先验证刻度收编）→ `chat` → `agents/studio` → `zhiyu/:room` → `fleets`（画布型，逐面把内层头迁进 `full-bleed`，每面跑一次 ego 真机）。理由：先用低风险面证明壳，再动高风险画布，避免一次性大爆。
- **D5 design-lint 增一条「无游离页头」规则（可选、后置）。** 扫描 `web/src/pages/**` 里非 `page-shell.tsx` 的裸 `<h1 className="text-…">`，入基线、随迁移下降。理由：防止下一个面又手搓页头。此条可作为最后一步，不阻塞主迁移。
- **D6 testid 与行为零改动。** 壳透传 `data-testid`（标题用 `titleTestId`），迁移时逐字保留既有 e2e 锚点。
- **D7 只改真正的骨架违规，不强行套壳。** 阅读 8 个候选面的真实代码后：`chat` 是无页头的对话画布（导航开关+状态条即 chrome）；`agents/studio` 是自带 back+可编辑名字的编辑器（有自己的标题栏）；`zhiyu/:room` 是 monogram+标题+状态+单菜单的紧凑头；`fleets` 是标题+视图切换+动作的连贯头；`custom-presets` 是嵌在材料市场的面板（`h2`）。这些**不是**"绕过骨架"，而是各自合理的画布 chrome——强行塞进 PageShell 会产生布局回归，违反"最小的完整改动"。故本变更只迁移真违规的 3 个列表/表单面，full-bleed 变体作为**给未来画布面的可用能力**保留，不在本轮改造上述面。判据：规则必须在真实数据上成立（criterion-must-fire-on-real-data），不为统一而统一。

## Risks / Trade-offs

- **画布页内层滚动与壳冲突** → `full-bleed` 内容槽不建滚动，只在页头固定；每面 ego 验内层行为不变。
- **迁移中双份页头短暂并存**（页面旧头 + 新壳头）→ 逐面原子替换，一次一个面，不批量半改。
- **`FleetsPage` 2572 行改动面大** → 放到最后，只换外层头与三态，不动内部逻辑。
- **尺度收编可能让某些面「变小」**（如 `ModelsPage` 从 2xl→xl）→ 这是目标（统一），但需 ego 复核可读性，必要时用响应式 `md:text-2xl` 仅限真正的大标题页（如 landing 型），列表页不放大。
- **与并行会话争用 wildcard 文件** → 迁移只点自己文件，不整份拷；push 走干净 worktree。

## Migration Plan

1. 扩 `PageShell`：固定刻度 + `full-bleed` 变体（向后兼容，默认 `default` 不变）。
2. 迁移 3 个真违规面 `models` / `dashboard` / `trace`，每面换页头 → 补三态 → ego 真机暗/亮主题。
3. 跑 `tsc` + `design-lint` + 受影响单文件红绿。
4. 回滚：`PageShell` 变体是加法，任一面回退只需还原该页文件；不涉数据/后端。

## Open Questions

- `MeetingRoomPage`/`LoginPage`/`SharePage`/`ZhiyuEmbedPage` 等非旗舰面是否本轮一并上壳？默认**不**——本轮锁定 proposal 列的 8 个旗舰面，其余留在「沿用 PageShell / 后续批」，避免范围膨胀。

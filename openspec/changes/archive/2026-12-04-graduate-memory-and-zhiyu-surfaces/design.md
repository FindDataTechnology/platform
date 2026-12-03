# Design

## Context

`pack-declared-builtin-surfaces` 的 seam 已存在：pack manifest 的 `surfaces` 段 → `declaredSurfaces()` → `mergeSurfaces()` → `resolvedLayout.declared` → `Sidebar`/`CommandPalette` 合并、`App.tsx` 条件挂载。知识库是唯一走过这条路的块。永忆、智语仍在保留面。

## Decisions

### D1 移出保留面，并在工厂预设里显式补位（不是保留在清单里）

保留面按 spec「不被任何 pack 增删」；只要 slug 还在 `RESERVED_SURFACES`，同 slug 的 pack 声明就会被 `mergeSurfaces` 的保留面优先规则压制，卸载无法让入口消失。这与「可装可卸」直接矛盾，二者不可兼得。所以与知识库同法：移出保留面。

代价是工厂预设 `standard-snapshot` 的 nav 由 `RESERVED_SURFACES` 派生，移出后会少两项。必须在预设里**显式点名** `memory`、`zhiyu` 并保持今日顺序：`inbox, chat, knowledge, resources, memory, agents, tuning, fleets, machines, flows, fleet, tasks, apps, channels, zhiyu`（`blueprints` 本就不在 nav）。`simple` 预设已显式含 `memory`、本就不含 `zhiyu`，不需改。

### D2 声明面仍派生自 `installed_packs`，不新增真源

沿用 parent 的结论：`db.listInstalledPacks()` 的 manifest 全文是唯一真源；不建「声明面」表。自举安装只是向 `installed_packs` 写三行。

### D3 访客车道豁免用「路由门位置」保证，不加新谓词

`App.tsx` 的 `/zhiyu/embed/*`、`/zhiyu/join/*` 在鉴权前早返回（约 340 行），渲染点位于 pack 声明门之前，因此只要声明门只包 `/zhiyu` 与 `/zhiyu/:roomId` 两个 `<Route>`，访客车道天然不受影响。不引入 `requires` 谓词去表达这件事——谓词在解析层，而这里的差异是路由层位置，加谓词反而多一层。

### D4 新建 `builtin-surface-graduation` 能力，不修改未归档的 `builtin-surface-binding`

parent change 尚未归档（tasks 4.1 等一次公开 CI run），其 capability spec 还只在 change delta 里。若本 change 用 MODIFIED 依赖那份 delta，归档顺序稍有不同就会校验失败。故把「graduation 的规则」单列成新能力，用 ADDED 需求自证，不引用 parent 的 requirement 文本。

### D5 移动端不在本 change 范围

移动端 `app/src/app/(tabs)/` 的 zhiyu tab 是否消费 `resolvedLayout.declared` 需实现确认。若是独立布局源，本 change 只做 web；移动端声明化留后续 change，并在 tasks 里如实记录结论（不假装覆盖）。

## Risks / Trade-offs

- **默认导航新失败模式**：移出保留面后，默认 nav 依赖自举安装与工厂预设点名。任何阻止自举或预设漏项的部署都会少「记忆」「智语」入口。缓解：单测同时断言「有自举 = 今日顺序逐条一致」与「无自举 = 入口消失」；预设里显式列名而非靠派生。
- **卸载墓碑**：与知识库同法，卸载写 `bootstrap.removed.<id>` tombstone，下一次启动不得把它复活。实现须复用既有 tombstone 机制，不新写一套。
- **访客车道**：若实现把声明门套在整个 `/zhiyu/*` 前缀上，会切断 embed/join。验收必须含「未装 zhiyu pack 时 `/zhiyu/embed/x` 仍渲染」。

## Migration

无数据迁移。首次启动自举安装三块，写入 `installed_packs`；已存在 tombstone 的块不复活。

## Test Plan

- `scripts/test-pack-surfaces.mjs`：`mergeSurfaces` 后 nav 与旧清单逐条一致；`PUBLIC_NAV_SLUGS` 含三个 slug；保留面不含 `memory`/`zhiyu`。
- `scripts/test-layout-resolution.mjs`：工厂预设 nav 顺序等于改动前快照；声明集为空时 `resolveContainer` 不含这两项。
- e2e（hermetic）：`resolvedLayout.declared` 含 memory/zhiyu 时入口可见、路由挂载；declared 为空时入口消失、`/memory` 落既有 404；`/zhiyu/embed/x` 在 declared 为空时仍渲染。
- 全量交 GitHub CI；本机只跑受影响的单文件做红绿对照。

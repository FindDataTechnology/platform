# Design

## Context

见 proposal.md — Why。关键既有事实（已核，勿重新发明）：

- 看板渲染是单一实现：`web/src/components/console/TeamConsole.tsx` → `ConsoleBody.tsx`，六块（team/stream/kpi/decisions/spend/orchestration）全部以舰队成员为数据根。壹座 `/fleets/:id/console` 与谦面 share 页挂同一个 `TeamConsole`，后者 `surface="share"`。
- 谦面已有一条生产级只读通道：`facet/team-console-proxy.js` 把 `GET /api/team-console/:slug` 转发到 platform 的 `GET /api/fleets/by-slug/:slug/console?surface=share`，不转发访客身份，404/503/空三态分明。
- 断点：`web/src/components/packs/PackDetailPage.tsx` 里 `showWizard && <FleetTemplateWizard ... onDone={() => setShowWizard(false)} />` —— `fleetId` 被丢弃；`AgentPackDetailPage.tsx` 已有 `onGotoMine` 这类「详情页传回调」的既有模式可循。
- `fleet-owner-surface` 现有要求止于「装作完成使新集群出现在总览坞」，没有「直达控制台」。

## Goals / Non-Goals

**Goals:**
- 装完就能看到刚建的舰队控制台，不用回总览坞找。
- 详情页把「声明了看板」和「有可打开的看板」对上，四态如实。
- 谦面用既有 share 代理，不新增取数通道。

**Non-Goals:**
- 不改看板渲染、不改六块的语义与数据源、不发明「单体看板」（非舰队包仍无看板——它们的成员数为 0，看板会是空板）。
- 不改控制台 view model 的 API 形状。
- 不做看板编辑/自定义。

## Decisions

**D1：向导的 `onDone(fleetId)` 由详情页消费，而不是让向导自己跳。**
向导是纯铸造组件（`onDone(fleetId)` 已经传出 id，只是调用方丢弃）。跳转是宿主的职责，保持向导无路由依赖——既有 `onCancel/onDone` 契约不变。

**D2：详情页拿「已发布状态」优先复用现成读面，其次一个只读投影。**
详情页需要知道「这个 pack 有没有已实化的舰队、发布没有」。首选：详情页已加载的 fleet/installed 数据里若带 `consoleSlug` 就直接用；若没有，新增一个**只读**端点（例如 `GET /api/packs/:id/console-handle` 返回 `{ fleetId, consoleSlug|null }` 或 `null`），服务端按 pack 查其模板来源的舰队。替代方案（让详情页遍历全部舰队）会在多舰队/多 owner 时糊掉归属，否决。

**D3：链接目标是 `/fleets/:id/console`（壹座）与 `/team-console/:slug`（谦面），都是既有只读面。**
不在详情页内嵌看板——渲染单一实现原则（pack-console 既有要求）不容详情页再造一套。

**D4：四态不合并成一句。**
「无声明 / 未建队 / 未发布 / 已发布」是四个不同事实。合并成「暂无看板」正是本仓反复禁止的「把不可用折成 false」类错误（fleet-owner-surface、pack-console 既有文风）。空态各带下一步（建队 / 发布 / 无需）。

## Risks / Trade-offs

- [详情页多一次只读请求] → 仅在 pack 声明了 `console` 时发；无声明零额外请求（逐字节不变）。
- [「已发布」状态可能滞后于 owner 刚点的发布] → 入口链接按 slug 生成，slug 由 publish 端点返回，详情页在装完/发布后刷新即可；即便滞后，最坏是显示「未发布」而实际已发布，点 owner 入口仍可在控制台页看到——不产生死链（分享链接只在有 slug 时给）。
- [facet 与 platform 两宿主都要改] → 同一 paas 仓，`web/` 与 `facet/web/` 两目录；改动是薄入口，不碰渲染。

## Migration Plan

无数据迁移、无 API 破坏。随下一次出片（facet 与 platform 同镜像两角色）生效。回滚 = 回退镜像；四态里「无声明」路径逐字节不变，回滚无残留。

## Open Questions

- 详情页取「已发布状态」用现成数据还是新增只读端点，取决于 `AgentPackDetailPage` 当前已拿到什么——实现时先读现有 props，能不新增就不新增（D2 的 fallback）。

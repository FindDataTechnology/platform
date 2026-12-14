# Proposal

## Why

pack 的「看板」链路已经完整：`console.blocks` 声明 → 装成舰队 → `/fleets/:id/console` 实时渲染六块 → publish → 谦面 `share` 只读（`facet/team-console-proxy.js` 已生产级，三态分明）。**断的只有「接缝」**：用户走不到它。

- 壹座：`PackDetailPage` 的 `FleetTemplateWizard` 建完舰队后 `onDone(fleetId)` 被丢弃（`onDone={() => setShowWizard(false)}`），刚建好的舰队**没有任何「去看板」入口**，用户不知道下一步去哪。
- 谦面：pack 详情页把 `console` 声明的块名列出来，但**不告诉用户这个包已有对外 `share` 看板**，也不给链接——声明了却看不见实际产物。
- 空态：无舰队 / 未发布时，两边都没有如实说明「需先建队 / 看板未发布」。

底层看板、双宿主单一渲染器、share 代理全部不改。这是一个纯「接缝」变更。

## What Changes

- 壹座 pack 详情页：`FleetTemplateWizard` 建队完成后，详情页据 `onDone(fleetId)` 呈现**看板入口**（链到 `/fleets/:id/console`），而不是静默关闭向导。
- 谦面 pack 详情页：声明了 `console` 的包，若其模板舰队已发布 `share` 看板，呈现**「查看对外看板」**链接（`/team-console/:slug`，经既有 `team-console-proxy` 读 `by-slug`）。
- 两处空态如实：无舰队→「需先建队」；有舰队未发布→「看板未发布（owner 可发布）」；无 `console` 声明→不渲染看板区（既有行为）。
- 一条跨宿主 e2e：装 fleet 包 → 建队 → 启动 → 看板有数据 → 发布 → 谦面 `share` 页匿名可见同款看板。

## Capabilities

### New Capabilities

（无新增能力——这是既有 `pack-console` / `fleet-owner-surface` 的接缝补全。）

### Modified Capabilities

- `fleet-owner-surface`: 增加一条要求——`装作` 完成后的入口闭合：向导完成 SHALL 让用户能直达该集群控制台（不只「出现在总览坞」）。
- `pack-console`: 增加一条要求——pack 详情页 SHALL 把「已声明的看板」与实际可打开的看板入口对上：有已发布 `share` 看板则给链接，未发布/未建队则如实说明，无声明则不渲染。

## Impact

- 代码：`paas/web/src/components/packs/PackDetailPage.tsx`（`onDone` 消费 + 看板入口）、`paas/web/src/pages/AgentPackDetailPage.tsx` / facet 对应详情页（传 `onGotoConsole` 与发布态）、`paas/facet/web/src/*`（谦面 share 链接与空态）。
- 后端：无需新增 API——`GET /api/fleets/by-slug/:slug/console?surface=share` 与 `GET /api/fleets/:id/console` 已存在；仅可能新增一个「按 packId 查其已发布舰队 slug」的只读投影（若详情页拿不到现成数据）。
- 数据/契约：不改任何清单形状、技能名、MCP、工具面、计费键；缺省行为逐字节不变。
- 部署：facet 与 platform 同镜像两角色，随下一次出片生效。

# Tasks

## 1. 壹座：向导建队后直达控制台

- [x] 1.1 `PackDetailPage` 消费 `FleetTemplateWizard` 的 `onDone(fleetId)`：有 `fleetId` 时记进 `castFleetId` 并渲染「控制台」入口（链 `/fleets/:id/console`），无则维持关闭向导。验证：`BoardEntry` 以 `castFleetId` 优先于 handle，`onDone(null)` 不设 id → 无入口；类型检查通过。
- [x] 1.2 入口只在装作成功时出现：`onDone(null)`（取消/失败）不设 `castFleetId`，不出现入口；无死链。

## 2. 详情页：声明看板 ↔ 可打开看板四态

- [x] 2.1 **结论：需新增只读端点。** 已核：`PackRecord` 与 `GET /api/fleets` 均不带 `sourceTemplate`/`consoleSlug`，详情页无法从现成数据得到「本包的舰队 id + slug」。新增 `GET /api/fleets/console-handle?packId=` → `{fleetId,state,consoleSlug}|null`（owner 作用域，复用既有 `findFleetByTemplate`）。实现在 `server/routes/fleets.js`，客户端 `fetchConsoleHandle`（`web/src/lib/fleet-owner-api.ts`）。
- [x] 2.2 四态 `BoardEntry`：无声明→不渲染；有声明未建队→「需先建队」（`pack-board-undeclared-yet`）；已建未发布→仅控制台入口；已发布→控制台 + 对外分享链接。`handle===undefined`（未回/不可用）不渲染（不知道≠没有）。
- [x] 2.3 分享链接只在 `handle.consoleSlug` 有值时出现。目标为谦面 `/t/<slug>`（**不是** `/team-console/`——已核 facet 公开页路由是 `/t/<slug>`，见 TeamConsoleView.slugFromPath）。

## 3. 谦面：share 入口与空态

- [x] 3.1 谦面公开看板页 `/t/<slug>` **本就存在**（`facet/web/src/TeamConsoleView.tsx`，读本机 fleet store `by-slug`）。本变更不改它，只让壹座详情页链过去。谦面详情页 `installSurface=false`，不呈现看板入口（无本机该包舰队）。
- [x] 3.2 文案五语齐（`boardOpenConsole`/`boardOpenShare`/`boardNeedsTeam`）：zh/en/ja/es/fr 已加，JSON 校验通过。

## 4. 测试

- [x] 4.1 四态 e2e：`e2e/reach-pack-console.spec.js` 覆盖 无声明/未建队/未发布/已发布 四态（stub `console-handle`）。**未在本机跑**——playwright 需 `web:build:e2e` + 干净树，本机 8GB 禁本地构建（纪律）；交 CI。
- [x] 4.2 负例（未发布无 share 链接、无团队无控制台入口）由 4.1 的三个非发布用例覆盖。
- [ ] 4.3 跨宿主真跑（装 fleet 包→建队→起动→console 有数据→发布→facet `/t/<slug>` 匿名可见）：交 CI/prod 验收，本机不能跑构建。

## 5. 收口

- [x] 5.1 `openspec validate reach-pack-console --strict` 通过。
- [x] 5.2 类型检查：`web` 与 `facet/web` 的 `tsc --noEmit` 均 EXIT=0；`node --check` 通过；`fleets.js` 模块可加载；`fleet-senses` 单测 14/14。

## Workflow follow-up

- 归档前 sync 两个 delta（fleet-owner-surface / pack-console）进主 spec。
- 出片：paas 公开快照 → CI（含 4.3）→ ccr → 滚 tag → ArgoCD（facet 与 platform 同镜像两角色）。

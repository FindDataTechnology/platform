# mobile-control-plane-tier1 — 移动端第一梯队：/tide 与 /abilities/board 独立读页

## 为什么

按 `scripts/mobile-parity-classification.json` 的真实缺口，48 条 web 路由里小程序 27 条、原生 26 条仍是「计划中」。其中最高频、最符合「先 platform 和 facet」的两条是：

- `/tide`：Tide 看板（卡片化、按页取数，内核 `packages/core/src/tide-board.ts` 已就绪，`web` 侧 r20–r22 已跑通真数据）
- `/abilities/board`：能力组合看板（内核 `packages/core/src/mobile-control-plane.ts` 已就绪）

两端现有的 `pages/control/index.tsx`（小程序）与 `app/src/app/control.tsx`（原生）把 goals / abilities / fleet / blueprints 塞在一页四个 tab 里，无法被三端路由对账门识别为独立落点；分类表因此仍把它们登记为「计划中」。本 change 为这两条给两端各补一个**独立、可深链、只读**的页面，复用内核归一化，不新建第二套移动后端。

## 故事

- story: `product-blueprints/mobile-clients.yaml#S-mobile-control-plane-read`

## 范围

- 小程序：`miniapp/src/app.config.ts` 注册 `pages/tide/index`、`pages/abilities-board/index`；两页读内核，遵循 `data-page-state` 三态、`@platform/core` 词条（缺键显示「待补」）、深色 `MP_RUNTIME_PALETTE`、触控 ≥44pt、主包 <2MB。
- 原生：`app/src/app/tide.tsx`、`app/src/app/abilities-board.tsx` 两个 Expo 路由；复用 `useThemedStyles(makeStyles)`、`appSafeBack`、内核归一化与三态契约。
- 分类表：`/tide` 与 `/abilities/board` 的 miniapp/app 状态由「计划中」改「已有」并带合法 `ref`（与两端 inventory 一致），理由与 `since` 一并更新。
- 单测：内核与两页的负例自证（503 ⇒「读不到」不当空列表；缺 stats ⇒「轮次未知」不写 0/12；错误态先于 loading）；跑三端对账门与 `test/mobile-*.test.mjs`。

## 非目标

- 不实现写操作（拍板/派活/改状态仍在桌面）。
- 不做真机商店截图与审核材料（那是上架链，另有证据缺口）。

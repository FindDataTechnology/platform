# Design

## Context

见 `proposal.md` — Why。设计层现状与约束：

- 谦面独立站是薄壳：谦面自有页（`EntryView/CatalogView/DomainsView/DocsView/MineView/CurateView/FleetsView/TeamConsoleView/详情组件`）+ 从壹座复用的共享件（`PackMarketView/PackDetailPage/AgentStudioPage/console/*/ui/*`）。共享件改一次，两个宿主都变。
- 两份设计契约同时生效：`facet/web/DESIGN.md`（谦面表面：字号阶、容器三档、三态、i18n、命名）与 `paas/DESIGN.md`（壹座 Night Workbench：一灯规则、颜色语义、原语）。
- 上一轮 `facet-human-friendliness` 已上线，只覆盖入口页；本 change 先 archive 它，再在其上扩到全站。
- impeccable 的 surface brief 现只覆盖 `facet/web/index.html`，需扩成多路由 + 双宿主。

## Goals / Non-Goals

**Goals**

- 全部可达页面经过同一套 critique → refine → audit，跨页节奏一致。
- 市场首屏不再是「搜索+骨架+空白」；领域页层级清楚、每卡一个主操作；详情面按文档可读性排；工作面空态给下一步。
- 共享件的任何改动在两个宿主都成立，且 foundation 闸全绿。
- 只用既有世界：蓝白 + 印章红 + 琥珀，无新色/字体/动效词汇。

**Non-Goals**

- 不重画世界（非 redesign）；不改路由、数据契约、后端。
- 不为了“更好看”给共享件加 host-conditional 分支；宿主差异只留在各自壳层。
- 不新增未登记的字号/间距任意值；不新增微标。

## Decisions

### D1 — 一次取证、一次改变、两面验收

一个 change 覆盖全站；共享组件改动随同一片出片，facet 与壹座 Store 面各验一次。理由：分两次会重新制造“两面分叉”的病因。

### D2 — 先系统审计，后逐页 refine

顺序固定：跨页一致性（页标题刻度、容器档、列表列数公式、三态形状、动效白名单）→ 页面级问题。理由：一页一个样比单页丑更伤整体信任。

### D3 — 每页按观众任务分模式

- Persuade：入口（已做，只做一致性复核）
- Operate：市场、目录、我的发布、内容运营、团队、创作台
- Read：领域、指南、详情面
同一页不混用两套手势；Operate 用已知模式，Read 保可读测度，Persuade 只留首屏主张。

### D4 — 共享件改动的判据是“两个宿主都不退步”

共享件只有在两个宿主都成立才可改；若只对一个宿主更好，改法回退到该宿主的壳层（wrapper / props / layout），不改共享视觉规则。

### D5 — surface brief 扩成多路由契约

在 `facet/web/.impeccable/surfaces/` 下把单一入口 brief 扩成覆盖全部路由；共享件在 brief 里标注“dual-host”。运行时用 `impeccable context --target facet/web/index.html` 与壹座宿主分别加载。

### D6 — 验证矩阵

| 面 | 匿名 | 登录 | 视口 | 语言 |
|---|---|---|---|---|
| facet 站 | 浏览/详情 | 我的/运营/团队/创作台 | 1280/768/390 | 五语抽三 |
| 壹座 Store 面 | 市场/详情 | 已装/创作台 | 1280 | zh/en |

- 登录面用 ego 复用测试账号登录态（`docs/TEST-ACCOUNTS.md`，主管理员 `aloadtree@...`）。
- 取证必须等数据落地；骨架被截进首屏不算结论。

### D7 — 不越过 foundation 闸

`check-locales`、`test-facet-shell-labels`、`design-lint`、web typecheck/build 全绿；需要放宽 baseline 的，写进 change 理由，不静默改基线。

## Risks / Trade-offs

- [共享件改动影响壹座] → 双宿主验收矩阵；只对一个宿主更好的改动回退到壳层。
- [市场首屏的“空白”是取数时序] → 取证前等待数据落地；用 settled 截图判定，不用加载瞬间。
- [页面多、一次改易失焦] → 按“系统审计 → 浏览面 → 详情面 → 工作面 → 共享件”分批推进，每批可独立验收。
- [五语同改遗漏] → 文案改动逐语种落，`check-locales` 兜底。
- [上一 change 未归档] → 实施前先 archive `facet-human-friendliness`。

## Migration Plan

1. `openspec archive facet-human-friendliness`（前置）。
2. 取证与系统审计（不动代码）。
3. 分批 refine，每批跑一次本地截图对照；共享件改动同步看壹座宿主。
4. 出片前跑全部门禁。
5. 出片 + 双宿主真机验收；通过后 `sync` → `archive` 本 change。
6. 回滚：镜像 tag 回退。

## Open Questions

- 无（影响规格/方案/任务拆分的未知项已在探索中定清）。

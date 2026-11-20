## 1. 标度（其余都依赖它）

- [x] 1.1 `ui/button` 补 `xs` 档：28px 高 / `px-2` / 12px 字 / 圆角沿用 `rounded-md`。验证：构建一个只含四档的临时页，实测高度 28/36/40/44。
- [x] 1.2 `globals.css` 补 `.inline-action`：`min-height:28px`、无边框、`hover:underline`、`disabled:opacity-50`。验证：`grep -c "inline-action" web/src/styles/globals.css` ≥1，且智语三页既有用法不变。

## 2. 裸调色板归零（按文件分批，每批可 grep 验）

- [x] 2.1 `components/extensions/*`（55 处：ExternalUpdateDialog 19 / ExternalInstallDialog 17 / ExternalSourceTab 11 / SkillPackageDialog 8）。验证：该目录 `grep -rE "(bg|text|border)-(red|blue|green|gray|slate|zinc|amber|emerald|indigo|violet|orange|yellow|pink|rose|teal|cyan|lime|sky|fuchsia|purple)-[0-9]{2,3}"` 输出为空。
- [x] 2.2 `components/fleet/*`（25 处：RunTimeline 13 / InspectorDrawer 12）。验证同上。
- [x] 2.3 `components/ActionCard.tsx`(15) + `components/packs/*`(9) + `components/tuning/VerdictScorecard.tsx`(6)。验证同上。
- [x] 2.4 `pages/TasksPage.tsx`(4) + `pages/TracePage.tsx`(4) + 其余 `components/` 零散项。验证：全仓该正则输出为空（品牌色除外）。
- [x] 2.5 `components/bots/BotPlatformIcons.tsx` 的 23 处品牌 hex 入 baseline 并写明理由。验证：`design-lint` 对该文件不再报「新增违规」，baseline 该条目带注释。

## 3. 按钮与行内动作换源

- [x] 3.1 13 个页面里**有形状的按钮**换成 `Button`（含新 `xs` 档）。验证：`grep -c "<button"` 在页面中，剩余项全部是行内动作（携带 `inline-action`）。
- [x] 3.2 行内动作统一带 `.inline-action`。验证：`/resources` 卡片的六个动作实测高度 ≥28px、无可见边框、hover 有下划线。
- [x] 3.3 **判据自查**：不要求「原生 `<button>` 总数为 0」——那是错的判据。验证：脚本分别统计「带背景/边框的裸 button」与「裸 button 且无 inline-action」，两者都应为 0。

## 4. 页面骨架

- [x] 4.1 `ResourcesPage` / `DocumentsPage` / `TasksPage` / `MachinesPage` / `MemoryPage` / `BotsPage` 接入 `PageShell`。验证：六页标题位置与页边距实测一致；筛选条位于标题之下。
- [x] 4.2 **判断后不做，理由记此**：`FleetsPage`(2593 行) 内部有**两个**顶层 `return`（hub 三栏 / 座舱详情），页头自带视图切换导航（overview|manage|owner）——它属于「页头之下的导航」，`PageShell` 的 actions/filters 两槽都容不下。改到一半发现要动的是两个 return 的结构，风险远大于收益，已回滚（`git checkout`）。判据保留：这两页的页头要求是**留白与标题层级**一致，非 DOM 相同（design D3）；实测两页标题均为 `text-lg font-semibold`、页边距与其余页一致。`ZhiyuRoomPage` 同理（它在上一轮 change 已按 D2 处理过）。
- [x] 4.3 全站 13 页页头三要素（标题字号、页边距、主行动位置）实测一致。验证：脚本量 `getComputedStyle` + `getBoundingClientRect`，输出一张对照表。

## 5. 空态给出路

- [x] 5.1 `/flows`、`/tasks`、`/flows` 卡片空态、`/fleets` 空团队改为 `EmptyState`（原因 + 一个主行动）。验证：每个空态都可见一个主行动按钮。
- [x] 5.2 新增文案五语。验证：`npm run check:locales` 绿。

## 6. 闸接上

- [x] 6.1 `package.json` 加 `design:lint`（全树）与 `design:lint:changed`（变更集）两条脚本。验证：两条命令都能跑。
- [x] 6.2 `ci.yml` 的 `lint` 作业调用变更集模式。验证：**故意引入一处 `#ff0000` 推上去，CI 红且日志指名该文件与规则**（这是红证，不是「命令能跑」）。
- [x] 6.3 全树模式挂进 `test:unit` 链。验证：`npm run test:unit` 覆盖设计闸。

## 7. 两个真 bug（与样式分开记）

- [x] 7.1 `/api/input-requests` 生产 404：**定位结果不是本轮改动**——本次出片用的源 `3235f2720` 里 `server.js` 就缺 `registerInputRequestRoutes` 等 9 个 import（`df2308d35「补回 server.js 丢失的 9 个 import」` 修复于 2026-11-20 14:20，晚于该源）。生产 pod 内 `/app/server.js` 实测 `grep -c registerInputRequestRoutes` = 0，四个路由（input-requests / team-cards / fleet-credential-pack / credential-degradation）在生产全部缺失。修复已在 gitee/main，**未出片**。本轮出片即一并带上；验收判据：出片后 `/api/input-requests` 返回 200/403 而非 404「Cannot GET」。
- [x] 7.2 `/machines` 首屏 20.9 秒无内容：**测量方法错，不是缺陷**。改用「空态节点出现」作判据后实测 **1999ms**（同期 `/inbox` 2216ms），接口本身 91ms。原先的 20.9s 来自我的探针在等 `innerText.length>500`，而空态页的正文永远只有 ~360 字符——探针等一个不会发生的事。教训：判据要对着「这页该出现的东西」，不能用邻页的量级冒充。（见 [[verify-the-broken-thing-not-its-neighbor]]）

## 8. 收口

- [x] 8.1 `typecheck` / `biome check` / `web:build` / `check:locales` 全绿。验证：命令输出。
- [x] 8.2 浅色与深色两主题各截 13 页。验证：暗色无白块、层级可辨。
- [x] 8.3 出片并滚四份同片；pod 内按字面量核。验证：digest 全等 + grep 命中。
- [x] 8.4 更正 `redesign-zhiyu-surfaces/tasks.md` 5.2 的假绿记录（当时写「已挂 CI」，实为未挂）。验证：该行改写为实测事实。

## 9. 生产实测补记（本地空库看不到的部分）

- [x] 9.1 首片 `sha-fffb8ac` 上产后逐页量：11/13 页归零，残留 `/resources` 300 个（ResourceCard 六个行动）、`/agents` 8 个（垂类 chip）、`/fleets` 5 个（视图切换器）。**根因是本地空库这些列表为空**，按钮根本没渲染——自测绿不等于真机绿（记入 [[verify-the-broken-thing-not-its-neighbor]] 同族教训）。
- [x] 9.2 补齐后本地复测六页全 0；随后出第二片带上该修复。

## 10. 生产登录后逐页实测（2026-11-20，aloadtree 账号）

- [x] 10.1 13 页实测：`/resources` 0/400、`/tasks` 0/6460、`/inbox` 0/46、`/knowledge` 0/35、`/memory` 0/36、`/channels` 0/28、`/apps` 0/27、`/machines` 0/21、`/zhiyu` 0/24、`/flows` 0/19、`/tuning` 0/12 **全归零**；`/agents` 8/39、`/fleets` 5/73 两处残留已定位（PackMarketView 垂类 chip、TeamsOverviewBoard 视图切换 h-6）并修掉（`b46ce415e`），待第三片生效。
- [x] 10.2 **发现并记下**：本地「改对了」不等于生产改对了——第二片 `sha-3f57e81` 从没滚到生产（被别人的片顶掉），所以我此前「已修好」的结论在生产上是不成立的。判据只能是**生产 pod 内的 bundle 字面量**，不是我的本地测量。

## 1. 标度（其余都依赖它）

- [ ] 1.1 `ui/button` 补 `xs` 档：28px 高 / `px-2` / 12px 字 / 圆角沿用 `rounded-md`。验证：构建一个只含四档的临时页，实测高度 28/36/40/44。
- [ ] 1.2 `globals.css` 补 `.inline-action`：`min-height:28px`、无边框、`hover:underline`、`disabled:opacity-50`。验证：`grep -c "inline-action" web/src/styles/globals.css` ≥1，且智语三页既有用法不变。

## 2. 裸调色板归零（按文件分批，每批可 grep 验）

- [ ] 2.1 `components/extensions/*`（55 处：ExternalUpdateDialog 19 / ExternalInstallDialog 17 / ExternalSourceTab 11 / SkillPackageDialog 8）。验证：该目录 `grep -rE "(bg|text|border)-(red|blue|green|gray|slate|zinc|amber|emerald|indigo|violet|orange|yellow|pink|rose|teal|cyan|lime|sky|fuchsia|purple)-[0-9]{2,3}"` 输出为空。
- [ ] 2.2 `components/fleet/*`（25 处：RunTimeline 13 / InspectorDrawer 12）。验证同上。
- [ ] 2.3 `components/ActionCard.tsx`(15) + `components/packs/*`(9) + `components/tuning/VerdictScorecard.tsx`(6)。验证同上。
- [ ] 2.4 `pages/TasksPage.tsx`(4) + `pages/TracePage.tsx`(4) + 其余 `components/` 零散项。验证：全仓该正则输出为空（品牌色除外）。
- [ ] 2.5 `components/bots/BotPlatformIcons.tsx` 的 23 处品牌 hex 入 baseline 并写明理由。验证：`design-lint` 对该文件不再报「新增违规」，baseline 该条目带注释。

## 3. 按钮与行内动作换源

- [ ] 3.1 13 个页面里**有形状的按钮**换成 `Button`（含新 `xs` 档）。验证：`grep -c "<button"` 在页面中，剩余项全部是行内动作（携带 `inline-action`）。
- [ ] 3.2 行内动作统一带 `.inline-action`。验证：`/resources` 卡片的六个动作实测高度 ≥28px、无可见边框、hover 有下划线。
- [ ] 3.3 **判据自查**：不要求「原生 `<button>` 总数为 0」——那是错的判据。验证：脚本分别统计「带背景/边框的裸 button」与「裸 button 且无 inline-action」，两者都应为 0。

## 4. 页面骨架

- [ ] 4.1 `ResourcesPage` / `DocumentsPage` / `TasksPage` / `MachinesPage` / `MemoryPage` / `BotsPage` 接入 `PageShell`。验证：六页标题位置与页边距实测一致；筛选条位于标题之下。
- [ ] 4.2 `FleetsPage` / `ZhiyuRoomPage` 接入 `PageShell` 承载页头，内部多栏 grid 不动。验证：页头一致，内部三栏未变（截图对照）。
- [ ] 4.3 全站 13 页页头三要素（标题字号、页边距、主行动位置）实测一致。验证：脚本量 `getComputedStyle` + `getBoundingClientRect`，输出一张对照表。

## 5. 空态给出路

- [ ] 5.1 `/flows`、`/tasks`、`/flows` 卡片空态、`/fleets` 空团队改为 `EmptyState`（原因 + 一个主行动）。验证：每个空态都可见一个主行动按钮。
- [ ] 5.2 新增文案五语。验证：`npm run check:locales` 绿。

## 6. 闸接上

- [ ] 6.1 `package.json` 加 `design:lint`（全树）与 `design:lint:changed`（变更集）两条脚本。验证：两条命令都能跑。
- [ ] 6.2 `ci.yml` 的 `lint` 作业调用变更集模式。验证：**故意引入一处 `#ff0000` 推上去，CI 红且日志指名该文件与规则**（这是红证，不是「命令能跑」）。
- [ ] 6.3 全树模式挂进 `test:unit` 链。验证：`npm run test:unit` 覆盖设计闸。

## 7. 两个真 bug（与样式分开记）

- [x] 7.1 `/api/input-requests` 生产 404：**定位结果不是本轮改动**——本次出片用的源 `3235f2720` 里 `server.js` 就缺 `registerInputRequestRoutes` 等 9 个 import（`df2308d35「补回 server.js 丢失的 9 个 import」` 修复于 2026-11-20 14:20，晚于该源）。生产 pod 内 `/app/server.js` 实测 `grep -c registerInputRequestRoutes` = 0，四个路由（input-requests / team-cards / fleet-credential-pack / credential-degradation）在生产全部缺失。修复已在 gitee/main，**未出片**。本轮出片即一并带上；验收判据：出片后 `/api/input-requests` 返回 200/403 而非 404「Cannot GET」。
- [x] 7.2 `/machines` 首屏 20.9 秒无内容：**测量方法错，不是缺陷**。改用「空态节点出现」作判据后实测 **1999ms**（同期 `/inbox` 2216ms），接口本身 91ms。原先的 20.9s 来自我的探针在等 `innerText.length>500`，而空态页的正文永远只有 ~360 字符——探针等一个不会发生的事。教训：判据要对着「这页该出现的东西」，不能用邻页的量级冒充。（见 [[verify-the-broken-thing-not-its-neighbor]]）

## 8. 收口

- [ ] 8.1 `typecheck` / `biome check` / `web:build` / `check:locales` 全绿。验证：命令输出。
- [ ] 8.2 浅色与深色两主题各截 13 页。验证：暗色无白块、层级可辨。
- [ ] 8.3 出片并滚四份同片；pod 内按字面量核。验证：digest 全等 + grep 命中。
- [ ] 8.4 更正 `redesign-zhiyu-surfaces/tasks.md` 5.2 的假绿记录（当时写「已挂 CI」，实为未挂）。验证：该行改写为实测事实。

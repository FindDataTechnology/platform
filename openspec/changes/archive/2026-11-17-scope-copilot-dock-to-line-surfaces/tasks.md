# Tasks — scope-copilot-dock-to-line-surfaces

## 1. 触发器替代全局 FAB

- [x] 1.1 `CopilotDock.tsx` 里删掉 `fixed bottom-5 left-5` 的 FAB，拆出
  `<CopilotDockTrigger />`（保留 `data-testid="copilot-fab"`，加 `data-dock-trigger`），
  点击 `window.dispatchEvent(new Event("copilot-dock:open"))`；
  `CopilotDock` 用 `useEffect` 订阅该事件打开面板。验证：`grep "fixed bottom-5"`
  在组件内零命中；`biome check` 四个改动文件零告警；web 构建通过
- [x] 1.2 保留 `embedded` 守卫：embed 文档与 iframe 内不渲染触发器（防止 dock 里再长一个按钮）。
  验证：`e2e/action-card-turn.spec.js` 4/4 通过（含「embed 无 copilot-fab」断言）

## 2. 三个线上文面挂触发器

- [x] 2.1 `BoardsPage.tsx`：在 `PageShell actions` 里加 `<CopilotDockTrigger />`，排在「返回」之前。
  验证：`e2e/copilot-dock.spec.js` 全部看板用例通过（它们在 `/boards/facet` 点该按钮）
- [x] 2.2 市场面：触发器挂在 `AgentMarketPage` 的 `PageShell actions`（仅 `active === "agents"` 时），
  **不**挂在 `PackMarketView` —— facet shell 也用同一个 view 但没有 Router 祖先，挂进去会踩
  「router hook 在无 Router 上下文里炸」的老坑（PackMarketView 自己为此改用 `window.location`）。
  验证：`/packs` 用例通过；`/agents?tab=tools` 上不出现
- [x] 2.3 `FleetsPage.tsx`：在头部 `fleet-create` 左侧加触发器。验证：
  `e2e/fleet-hub.spec.js` 9/9 通过（含 hub copilot 用例）
- [x] 2.4 无线上文的页面确认无入口：新增用例
  `e2e/copilot-dock.spec.js`「no line context, no dock entry」断言 `/chat`、`/knowledge`
  上 `copilot-fab` 计数为 0。验证：该用例通过

## 3. 面板定位与万星 widget 收起

- [x] 3.1 dock 面板 `left-0` → `md:left-[240px]`，`navCollapsed` 时 `md:left-0`
  （App 传 prop）。验证：新增用例「the open dock does not cover the nav rail」——
  1280px 下 dock 的 `boundingBox().x >= 240`，且侧栏 `settings-btn` 仍可点
- [x] 3.2 窄屏（<md）保持覆盖行为不变：`md:` 前缀只在桌面生效，窄屏仍是 `left-0`。
  验证：构建产物类名带 `md:` 前缀（人工核对）+ 全量 fast 套件无布局相关失败
- [x] 3.3 `web/index.html` 的 loader 加 `data-open="0"`。验证：`web/dist/index.html`
  含 `data-open="0"`（`grep -o 'copilot.js[^>]*'`）

## 4. 文案与文档对齐

- [x] 4.1 五语 locale：`packs.market.assistantHint` 去掉「右下角」表述改为指向页头按钮；
  新增 `copilot.open` 文案键（触发器 label）。验证：`grep -rn "右下角" web/src/locales`
  零命中；五份 JSON 均可解析；`npm run check:locales` 通过
- [x] 4.2 `docs/acceptance-criteria.md` D 节第一条改为「从线看板/pack 市场/舰队页头部点击
  副驾按钮」，并写明 dock 出现在侧栏右侧、无线页面无按钮。验证：文档与代码路径一致（人工核对）

## 5. 回归与真机验收

- [x] 5.1 `e2e/copilot-dock.spec.js` **9/9 通过**（原 7 条 + 本次新增 2 条）。
  基线的「rejected switch retry」这次也通过——它此前失败是被右下角万星 iframe 遮挡所致
- [x] 5.2 `e2e/fleet-hub.spec.js` **9/9**、`e2e/action-card-turn.spec.js` **4/4**、
  `e2e/line-boards-ux.spec.js` + `e2e/wire-board.spec.js` + `e2e/market-card-relation.spec.js`
  **17/17** 通过
- [x] 5.3 `e2e/packs.spec.js`：修了 hermeticity 泄漏——页面挂着线上真实万星 loader，
  其跨站 iframe（`position:fixed; bottom:0; right:0`）吃掉右下角点击。首轮全量 754 条里
  26 条失败、**其中 15 条是同一个 `intercepts pointer events`**。修法升级到项目级
  `launchOptions`：`--host-resolver-rules=MAP wanxing.finddatatech.cloud ~NOTFOUND`
  （见 design D9）。`packs.spec.js` 25/25、`external-sources` 13/13、`facet-shell` 24/24、
  `agent-serving+agent-permission+composer-stop+chat-polish` 23/23 全绿
- [x] 5.4 既有失败已逐条定位并记录（design D10），全部与本刀无关：
  `agent-service-config` 2、`auth-catalog` 2、`dsh-matrix-lock` 1、`library-tools` 2
  （spec 断言未跟上 11-10 的 rung 档位头）、`live-runtime-control` 1、
  `registry-connect` 2（spec 仍按 `button` 找 Store，实际已是 `role="tab"`）、
  `starter-teams-sequence` 1（并发会话未提交的 `packGuides.ts` 加了第 6 条 starter team）。
  另有 4 条顺序敏感（fleets / session-open / session-navigation-streaming / session-ownership）
  单独复跑全绿。每一条都做了「移除本刀改动后复跑仍失败」或「单独跑通过」的反证
- [x] 5.5 出片线上真机：`iframe[data-wanxing-copilot]` 收起态存在（无 `wx-embed-panel`）、
  `copilot-fab` 只在三个线上下文面出现、dock 打开不遮侧栏。验证：生产域名浏览器实测 +
  testid 断言，记录镜像 tag。**已完成**：镜像 `law-bench/platform:sha-816ff0f`
  （ccr digest `sha256:7eb73091`，与 hkccr 同 digest）；四份同片 rollout 全绿；
  真机实测——首屏 widget 高 80px 且 URL 无 `open=1`、无展开面板；`/chat` 与 `/knowledge`
  无按钮，`/boards/facet`、`/agents?tab=agents`、`/fleets` 有「副驾」按钮且 `position:static`
  （非浮动）；看板页点开后 dock `x=240` 与 240px 侧栏相接不重叠，iframe 载入
  `board=facet&preset=facet-assistant`；`context()` 递 `{line:"壹座",page:"/boards/facet",entity:"facet"}`；
  控制台零 JS 错误

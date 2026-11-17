# Design — 副驾 dock 入口收敛到线上文面

## Context

`adopt-wanxing-copilot-in-paas`（已于 2026-11-17 归档）把万星跨线副驾挂到壹座，
并把原生 `CopilotDock` 的 FAB 从右下挪到左下以避开万星 iframe 的
`z-index:2147483000`（`41e91146f`）。当事人当场就反馈「怎么有两个驾驶舱，副驾被挤到
左边很奇怪」——挪位解决了**遮挡**，没解决**可分辨性**和**位置合理性**。

现有硬约束（读代码确认）：

- `CopilotDock` 只在三处能解析出线：`/boards/:line`（路径段）、`/packs` 与
  `/agents?tab=market`（固定 `facet`）、`/fleets`、`/fleets/:id`（固定 `fleets`）。
  其余路径 `boardLine = null`，iframe 打开的是无上下文的 `/chat?embed=copilot`。
- 面板尺寸 `w-[min(420px,92vw)] h-[70vh]`，`left-0 bottom-0`；侧栏固定 `w-[240px]`。
- 万星 loader：`OPEN = data-open !== "0"`，`web/index.html` 未写该属性 ⇒ 首屏展开。
- 主规格 `openspec/specs/web-chat-ui:192` 仍写「在所有登录后的页面提供全局副驾入口
  （悬浮按钮）……在右侧呈现副驾 dock」，与代码（左下）已经矛盾。

## Goals / Non-Goals

**Goals**

- 页面上最多一个「浮窗」——即万星跨线副驾；`CopilotDock` 不再是第二块浮窗。
- 保留 dock 的全部能力：preset 注入/关闭恢复、pack inspection 上下文、fleets 选择镜像。
- dock 打开时不再遮挡导航侧栏。
- 首屏安静：万星 widget 先以 48px 圆钮出现。

**Non-Goals**

- 不删 `CopilotDock` / `copilot-presets.js` / `copilot-pack-context.ts`（职责仍成立）。
- 不改万星 loader 协议、`context()` 形状、身份折中（D4 的「壹座用户单独登录一次万星」）。
- 不给无线上文的页面发明新的上下文来源（主对话就是那里的对话入口）。
- 不动 `preset` 的运行时语义（dsh 重启路径）。

## Decisions

### D1 入口归属判据：按「有没有线上文」挂载，而不是按「全局/局部」

原来 FAB 是全局的，理由是「副驾随时可用」。但读代码后这个理由站不住：没有线的页面，
dock 解析注入的只有空上下文——它退化成「主对话旁边第二份聊天」，而主对话本来就在那一屏。

判据改成一句话：**dock 只在能给出线的面上有入口**。三处映射保持不变，只是入口从
`fixed` 浮窗搬进各自的页面头部。

替代方案：把 dock 降成侧栏菜单项（保留全局可点）。否决理由——侧栏已经挤了会话列表、
状态行、工作台与设置两个图标位；再加一个「副驾」会继续制造「两个副驾」的分辨成本，
而且从侧栏打开仍然是无上下文的那一份。

### D2 触发通道：CustomEvent，不加 store、不加 context

`CopilotDock` 现在是 App 直接挂载的组件，用 `useState` 管开关。改成「页面里的按钮
触发根上的面板」需要一个跨组件通道。仓库已有先例：`fleets:selection`（`FleetsPage` →
`CopilotDock` 监听）与 `board_changed` 都用 `window.dispatchEvent(new CustomEvent(...))`。

沿用同一条车道：`<CopilotDockTrigger />` 只做
`window.dispatchEvent(new Event("copilot-dock:open"))`，`CopilotDock` 用
`useEffect` 订阅。不引入 zustand slice、不引 React context——一个按钮一个事件，
是最小可用的形状，也和本仓既有做法一致。

代价（明说）：事件是全局的，同一时刻多处挂触发器时，点哪个都是开同一个 dock——这恰好
是想要的语义（dock 是单例，线由当前路由决定）。

### D3 面板定位：贴侧栏右缘，跟随折叠状态

`left-0` 改成 `md:left-[240px]`；`navCollapsed` 时 `md:left-0`。读取方式取「由 App 传
prop」而非「dock 自己摸 DOM」：App 已经持有 `navCollapsed`，传一个布尔比在组件里
`document.querySelector` 更直接，也不会在折叠切换时漏更新。

宽度不动（`min(420px,92vw)`）：420px 在 240px 侧栏右边仍有空间，且不动它会话区域尺寸
不会跳。

### D4 万星 widget 默认收起：`data-open="0"`

`copilot.js` 的 `OPEN` 只影响挂载时的 iframe 高度（`640px` vs `80px`）与 URL 上的
`open=1`。收起态 widget 自己渲染 48px 圆形启动器（`EmbedView` 的
`wx-embed-launcher`），点开才发 `wx-copilot-state` 把 iframe 撑开。

识律线是显式 `data-open='1'`（`fd-lex/web/src/console/WanxingCopilot.tsx`），
壹座反过来取默认值纯属遗漏。改成 `"0"` 后：首屏只有一个 ✦ 圆钮（右下），
`CopilotDock` 的触发器（页面头部）与之隔得很远，两者不再互相干扰。

替代方案：什么都不写、让 loader 默认开。否决——一进页面就压一块 420×640 面板在内容上，
用户第一眼看到的就是两个助手在说话。

### D5 规格改写口径

主规格那条要求的前半句（全局悬浮入口 + 右侧 dock）同时与实现和本刀方向矛盾，
必须重写而不是新增一条并列要求——并列会留下两条互相打架的要求。

改写为：入口 SHALL 挂在该面解析出线上文时出现；dock SHALL NOT 遮挡导航侧栏；
万星 widget SHALL 默认以收起态挂载。「独立会话 / 不干扰主对话」等其余条款原样保留
（它们仍然成立且被 e2e 钉着）。

### D6 testid 不动

`copilot-fab` 这个名字已经不准确（不再是 floating action button），但它是三份 e2e
（`copilot-dock.spec.js` ×4、`fleet-hub.spec.js`、`action-card-turn.spec.js` 的反向断言）
的锚点。改名会牵动四处断言且零行为收益。保留 testid，在组件注释里说明它现在是
「页面内的 dock 触发器」，等哪天这批 e2e 自然重写再顺手改。

### D7 市场面的触发器挂在页面壳，不挂在 PackMarketView

`PackMarketView` 同时被壹座 `/agents?tab=agents` 与 facet 独立 shell 复用，后者没有
Router 祖先（这个 view 自己为此把 URL 读取改成了 `window.location`——注释里记着
「router hook 在无 Router 上下文里 blank 了 #/packs」的回归）。把触发器塞进 view 会重新
踩这个坑，而且 facet shell 没有 dock，挂上去是颗死按钮。

所以市场面的触发器挂在 `AgentMarketPage` 的 `PageShell actions` 上，且只在
`active === "agents"` 时渲染——tools/skills/mine 三个 tab 没有线。

### D8 触发器不用 router hook

同上：`CopilotDockTrigger` 只读 `window`（`self !== top` 与 `?embed=copilot`），不调
`useLocation`。**有没有线上文由「谁挂载它」决定，不由组件自己判断**——这个组件只会被
三个已知的线上下文面挂载，在别处出现就是植入错误。

### D9 e2e 必须屏蔽真实万星源（顺带修的既有缺陷）

`web/index.html` 与 `facet/web/index.html` 的 loader 都指向生产域名，而 Playwright 加载的
就是同一份 HTML。于是 hermetic 套件里也真的会拉起那个跨站 iframe——它
`position:fixed; bottom:0; right:0` 且 z-index 由协议决定，会**吃掉右下角所有点击**。

首轮全量（754 条）26 条失败，其中 **15 条是同一个 `intercepts pointer events`**，
横跨 `external-sources`（7）、`facet-shell`（2）、`agent-serving`（3）、
`chat-polish`、`composer-stop`、`agent-permission`。反证：把本刀的 `data-open="0"`
去掉，失败点提前到第一个右下角按钮（`pack-draft-create`），说明与本次 UI 改动无关、
是这个泄漏一直在。

修法放在项目级 `launchOptions`：
`--host-resolver-rules=MAP wanxing.finddatatech.cloud ~NOTFOUND`。
选它而不是逐 spec `page.route` 的理由：spec 文件太多、每个都会点某个角落；DNS 层拒绝
一次覆盖全部，且不能在 spec 里漏掉。逐 spec 挡只能治当前已知的那几个文件。

**收缩说明（诚实记录）**：`data-open="0"` 把面板从 420×640 收成 420×80，但没有消除
这个 iframe——收起态仍浮在右下角。所以产品侧对真人用户的改善是「首屏安静」，
「e2e 不再被吃点击」靠的是 D9 的 resolver 规则，不是 `data-open`。

### D10 与本刀无关的既有失败（逐条定位，不修）

首轮全量 754 条 26 失败 → 上 D9 的 resolver 规则后 **15 失败 / 708 通过**。
15 条逐条复跑定位如下，**全部与 dock 入口改造无关**（每条都用「移除本刀全部改动后
复跑仍失败」或「单独跑通过」反证）：

| spec | 条数 | 真因 |
|---|---|---|
| `agent-service-config` | 2 | `POST /api/packs/:id/versions/:v/deploy` 60s 超时 |
| `auth-catalog` | 2 | persona preset 不落 `current_preset`；fork 回合 mirror 只有 3 条（期望 >3）。疑似并发会话未提交的 `dsh-profile.js` WIP（87 行，fleet plugin rows / route exclusivity）——persona preset 正是它的产物 |
| `dsh-matrix-lock` | 1 | `DSH_MATRIX_OVERRIDE=1` 用例 120s 超时 |
| `library-tools` | 2 | `documents-search.js` 自 2026-11-10 起在空结果前加 `(rung: keyword · via: -)` 档位头，spec（10-31）仍断言 `/^No matches/` |
| `live-runtime-control` | 1 | `turn-usage` 不出现；`AssistantTurn.tsx` 有并发会话未提交的 WIP（StreamingMarkdown / compaction 脚注） |
| `registry-connect` | 2 | spec 用 `getByRole("button", {name:/store/i})`，但 2026-11-10 `68db953e0` 把扩展页换成 foundation `Tabs` 后 Store 变成 `role="tab"` |
| `starter-teams-sequence` | 1 | 并发会话未提交的 `web/src/lib/packGuides.ts` 给 `STARTER_TEAMS` 加了第 6 条（`role: "builder"`），spec 断言 5 条 `li` |

另有 4 条**顺序敏感**（`fleets`、`session-open`、`session-navigation-streaming`、
`session-ownership`）在单独/小批复跑时全绿——`playwright.config.js` 的注释已记录这批
shared-runtime 套件对顺序与负载敏感。

## Risks / Trade-offs

| 风险 | 缓解 |
|---|---|
| `/chat` 上再也没有 dock 入口，习惯「副驾当第二聊天窗」的人会少一个动作 | 有意为之：那里的对话入口是主对话与万星 ✦；PR 说明里点名这条变化 |
| 触发器与页面头部既有按钮抢位置（尤其 boards 的 actions 已放两个按钮） | boards 用 ghost 小按钮 + icon，排在「返回/打开原站」之前；fleets 放在「创建」左边；市场放在搜索行右端 |
| `copilot-dock:open` 事件在 dock 未挂载（`copilotEnabled=false`）时无人接收 | 无副作用，事件丢弃；`copilotEnabled` 的 kill switch 语义不变 |
| 页面挂着真实万星 loader，其 iframe 在 e2e 里吃点击 | D9：该 spec 屏蔽第三方源；产品侧靠 `data-open="0"` 把首屏收成 48px 圆钮 |
| 面板贴 `left-[240px]` 后，窄屏（<md）仍会盖住抽屉 | 窄屏本来就是覆盖式抽屉，dock 面板保持全宽行为，不额外优化 |
| 万星 widget 收起后，新用户不知道右下角圆钮是什么 | 收起态启动器本来就带图标与 aria-label；文案提示在 dock 的触发器与市场 hint 里给 |

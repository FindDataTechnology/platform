# 本地优先的 dashboard 缺口——实测事实输入（2026-12-11 深夜，主理人取证）

> 用户原话：「tide 其实必须是本地优先的，因为这是软件公司的核心资产，就是 facet 等很多人使用也是本地用的。」
> 本文件是**输入材料**（可复跑测量），撰写权属提案岗。

## 事实 1：`facet dashboard` 能起，但本地 dist 是一份坏构建 → 白屏

- `node facet/cli/facet.js dashboard` 正常：起服务（loopback）、`/api/health` 200、`/api/tide/tasks` 200（台账数据层一直是活的）。
- 浏览器（ego）打开 `http://127.0.0.1:3210/`：#root 为空、白屏。注入错误捕获后唯一错误：
  ```
  Uncaught TypeError: Failed to resolve module specifier "@platform/core"
  ```
- 本地 `web/dist`（12-10 23:43 构建物，gitignored）：10+ 个 chunk 含裸模块 `from"@platform/core"`。
- 根因：`web/node_modules/@platform/core` 是指向**另一个仓**（`~/finddata/paas/web/node_modules/@platform/core`）的符号链接，链到不存在的文件。已在本机手工改指本仓 `packages/core`（`../../../packages/core`）修复——但这是本地环境毛边，`npm install` 会不会再写坏取决于安装当时的 cwd。
- **对照**：线上 facet（同 tag 镜像）的 bundle 干净（0 命中）——CI 干净构建正常。

## 事实 2：本地 dist 陈旧（缺 12-11 的新页）

- 本地 dist 构建于 12-10 23:43；`TideBoardPage.tsx` 首次提交 12-11 04:01（398370ce6）。**本地的 /tide 页在 dist 里根本不存在**——这就是用户看到「tide dashboard 打不开」的直接原因之一。

## 事实 2b（对事实 2 的更正 + 两套 SPA 的布局，2026-12-11 深夜第二轮）

镜像里躺着**两个 web dist**，之前「该 chunk 在 `/app/facet/web/dist`」的记载是**错的**：

| 路径 | 资产数 | 内容 | 谁在服务 |
|---|---|---|---|
| `/app/web/dist` | 132 | **平台 SPA**（`<title>Platform</title>`，含 TideBoardPage、导航含 Tide 项） | `npm run web:build` 产物；线上 platform 服务服它 |
| `/app/facet/web/dist` | 53 | facet thin SPA（`facet/web/src/App.tsx` 零 tide 引用，**没有 /tide 路由**） | 线上 facet 服务（`FACET_WEB_DIST=/app/facet/web/dist`） |

- `facet dashboard` 本地选 dist 的逻辑（`facet/cli/facet.js` 的 `boardWebDist({entry})`）：`dist/board/web/` → `entry/../web/dist` → `entry/web/dist`。仓根 entry（`facet/index.js`）⇒ 选 repo `web/dist`，即**平台 SPA**。
- 第一轮镜像从 `facet.finddatatech.cloud` 取，拿回的是 thin SPA——**放错了地方**（字节对、语义错：那个宿主根本不提供 TideBoardPage chunk，早前取到的「2034 字节 chunk」是 SPA fallback HTML）。第二轮的正确答案来源：同 tag facet pod 的 `/app/web/dist`（与 CI 产物逐字节一致，`kubectl exec tar` 流可取）。
- 已修：本地 `web/dist` 换成 pod 的 `/app/web/dist`（132 资产、`grep @platform/core` = 0、无 fallback 假货；旧的 thin SPA 镜像留在 `/tmp/web-dist-thinspa-mirror-backup`，最初坏构建在 `/tmp/web-dist-broken-backup`）。
- 验证（ego，`http://127.0.0.1:3211/tide`）：#root 渲染 22440 字符、零 JS 错误、导航含 Tide、页面到达「Tide board not connected」诚实块——**页面路由问题已消除**，剩下的只是事实 3 的同源缺省（未接线）。
- 推论（给提案岗）：`facet dashboard` 在**发行物**（npm dist 单文件包）里没有 repo `web/dist` 可落，`dist/board/web/` 才是发行布局——本地优先的 dashboard 需要发**平台 SPA**进 dist 包，或至少让「dist 缺失/错 SPA」时的自检给出明示（见建议 3）。


## 事实 3：`/tide` 页对「同源 facet」没有缺省基址 → 即使构建正常也显示「未连接」

- `TideBoardPage.tsx:51-57`：`boardUrlOf(config) = config?.tideBoardUrl ?? ""`；空 ⇒ 诚实 not-connected 块、零请求。
- `tideBoardUrl` 唯一生产者是 **platform server**（`server/routes/misc.js:719`，读 `TIDE_BOARD_URL` env）。
- **facet 不提供 `/api/config`**（本地 in-pod 均 404）——`app-config-store.ts:133` fetch 失败 ⇒ tideBoardUrl 永远 null。
- 结论：**facet 自己主持的 dashboard，看自己的 tide 台账，结构上不可能连上**。同源场景应缺省为同源相对路径（直接 fetch `/api/tide/tasks`），现在没有这条。
- 对照：壹座（platform）嵌入 facet 看板的路径是配置 `TIDE_BOARD_URL`（40 今晚已配 `http://10.43.71.119:3200`）——那是跨宿主场景，有答案；同源场景没有。

## 事实 4（用户论点的事实面）：本地使用的现状

- 13 个 harness target（`facet install`）+ 本地 `facet chat`（内建 dsh，BYOK 不触达平台）+ 本地 `facet dashboard`（loopback、免登录 owner@local）——**本地面本身都在**，坏的是最后一步：本地 dashboard 的前端产物（构建链）与数据接线（同源缺省）。
- `facet dashboard` 输出已有诚实降级（「页面壳缺失——SPA 未构建」当 dist 不存在时）；但**dist 存在而内容是坏构建**时没有任何自检——白屏无提示。

## 事实 5：`tide dashboard` 是未知子命令（用户原样粘贴过 CLI 报错）

- `tide help` 列 15 个子命令（status/budget/list/show/events/admit/dispatch/ask/cancel/pair-repair/env-round/reconcile/blueprint/help）——**没有 dashboard/board**。看板唯一入口是 `facet dashboard`（别名 `board`）。
- `tide blueprint board` 是**蓝图故事级**渲染（读 product-blueprints + 台账），不是运行台账看板——两个「board」不同义，用户敲 `tide dashboard` 时指的是后者。
- 用户原话：「应该有一个机制进入 dashboard 啊，命令行要支持这种行为吧」。
- 判读留给提案岗，可选项：(a) `tide dashboard` 作为薄壳转调 `facet dashboard`（检测 facet 在 PATH，不在则给三级探测提示——与既有 proposal 的入口探测同一机制）；(b) 报错文案带指路（「未知子命令 dashboard（你要找的可能是 `facet dashboard`）」）；(c) 两者都做。注意 tide 是独立 npm 包（facet-tide），若选 (a) 要处理 facet 不在的情形，不能硬依赖。

## 事实 6：发行物（npm 安装的 facet）不带任何页面壳

- 用户机器上的实际入口链：`which facet` = `/opt/homebrew/bin/facet` → npm link → `~/finddata/paas-tide/facet/cli`（全局 0.5.5，构建于 12-10/12-11，**有 dashboard 子命令**）。用户跑的就是这条链；此链的 dashboard 服务入口 = `facet/cli/dist/board/index.js`（bundle），**页面壳解析 `dist/board/web`——发行包里没有这个目录**。
- `scripts/build-facet-cli.mjs` 的产物 `facet/cli/dist/` 实测无 `web/` 目录；`boardWebDist()` 三个候选（`dist/board/web/`、`../web/dist`、`web/dist`）在发行包里全部落空 ⇒ 发布安装的 `facet dashboard` 只起 API，页面壳按设计打「缺失——SPA 未构建」。
- **实证修复方向可行**（我已亲手验证后回滚）：把平台 SPA 拷进 `facet/cli/dist/board/web/` 后重启，`boardWebDist` 立刻选中它（启动行「页面壳 /…/dist/board/web」），ego 实测 `/tide` 渲染 22440 字符、导航含 Tide、到达「Tide board not connected」诚实块（剩余=同源缺省）。即候选 1 是为发行布局留的正确落点，**只缺构建步骤把 SPA 拷进去**（`files: ["dist/"]` 已覆盖该路径）。
- 复跑：`node scripts/build-facet-cli.mjs && ls facet/cli/dist/board/ | grep web || echo NO_WEB_SHELL`；放壳后 `node facet/cli/dist/facet.js dashboard --no-open --port 3212`，启动行应显示 `页面壳 <...>/dist/board/web`。
- 对「本地优先」的含义：repo 检出形态修好 dist 即可用（事实 2b）；**npm 安装形态下没有可修的 dist——平台 SPA 根本没进包**。要么 build 把平台 SPA 打进 `dist/board/web/`，要么由外部（网关/CDN）提供壳。

## 建议提案岗回答（判读留给它）

1. 「本地优先」的最小判据：本地 `facet dashboard` 打开 `/tide` 能看到本机台账（多少卡、什么状态、gate 证据）——是否应写成蓝图 story + 判据？
2. 同源缺省怎么定：`boardUrlOf` 空 ⇒ 同源相对路径（`""` 或 `"."`）？如何与「platform 未配置 ⇒ 诚实未连接」区分（同源 facet 有 `/api/tide/tasks` 时才算 connected）？
3. 坏 dist 自检：`facet dashboard` 起服务前能否做一次 dist 有效性探测（如取 index.html 引用的首个 chunk，check 其无裸模块 / 可达）？失败时给出「dist 陈旧/损坏 → 重建命令」而非白屏。
4. 本地构建可复现：`web/node_modules/@platform/core` 的符号链接由 `npm install` 的哪个机制产生（file: 依赖），如何保证指向本仓（workspaces / postinstall 校验 / 去掉 file: 依赖改 vite alias）？
5. 与既有 change 的关系：`tide-portable-onboarding`（跨 harness 上岗）管「装完能用」；本缺口是「本地 dashboard 能用」——两条故事是否同属蓝图 `tide-dashboard` 的延伸？
6. `tide dashboard` 入口（事实 5）：薄壳转调 facet 还是只改报错文案？若转调，facet 缺失时的降级文案要与 `tide-onboard` 的三级探测一致（同一个纯函数，别写两份）。

## 复跑命令

```bash
node facet/cli/facet.js dashboard --no-open --port 3211 &
curl -s http://127.0.0.1:3211/api/health            # 200
curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3211/api/config   # 404（facet 无此路由）
# 浏览器：http://127.0.0.1:3211/  → 修复前 #root 空（Failed to resolve "@platform/core"）
ls -la web/node_modules/@platform/                  # 符号链接指向哪个仓
grep -c "@platform/core" web/dist/assets/index-*.js # 修复前 >0
```

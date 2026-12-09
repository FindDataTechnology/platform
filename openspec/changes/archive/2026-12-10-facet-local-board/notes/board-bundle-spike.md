# board bundle spike（task 5.1）—— 实测记录与降级判据

日期 2026-12-10；仓 `paas-tide-board` @ `tide-board-work`；机器 8GB，**本 change 不 build**（CI 是判官）。

## 命令（真跑）

```bash
npx --yes esbuild@0.25.0 facet/index.js \
  --bundle --platform=node --format=esm --target=node20 \
  --packages=external --outfile=tmp/board-spike/index.js
```

- `tmp/board-spike/index.js` 在仓内，`node_modules` 可解析；`--packages=external` 等价于把
  `better-sqlite3` / `express` 等全部依赖留在外部（不内联）。
- 结果：**成功**，2.1s，产出 **2,377,859 字节**。本仓任何 `node_modules` 都没有 esbuild（root / web /
  facet/web / facet/cli 全无），只能 `npx` 取 `0.25.0`；发布流程里若要用，必须自带 esbuild 依赖。

## 起服务暴露的缺口（按出现顺序，都是真跑日志里的 ENOENT）

1. `runtime-profiles.json` —— 打完的包仍按相对路径读 `lib/*.json`。缺：`runtime-profiles.json`、
   `harness-catalog.json`、`builtin-capabilities.json`（拷贝后才继续）。
2. `dsh-profile-template/platform-preset-bridge.js` —— 整个目录都要拷（22 个文件）。
3. `server/tool-discovery.js` + `chart-replay-allowlist.json` —— 动态拼路径读，esbuild 看不见。

结论：bundle 要发布，必须连同**一整套 json 表 + 模板目录**一起进 `dist/board/`，而且要有人维护这份清单
（漏一个就是启动即崩，且崩在用户机器上）。这不是 esbuild 的事，是发布形态的事。

## 一个真缺陷（已修，且值得记）

`facet/board-dispatch.js` 原实现 `import { facetChatArgs } from "../scripts/tide.mjs"`。`scripts/tide.mjs`
的 main guard 是 `process.argv[1] === fileURLToPath(import.meta.url)`——打包后**两者同为 bundle 路径**，
于是只要 import 就执行 tide 的 CLI main，把 usage 打进服务日志。修法：board-dispatch 自己实现
`facetChatArgs`/`facetLaunchCommand`，并用 `scripts/test-facet-board-dispatch.mjs` 把用到的 flag 钉在
`facet chat --help` 的目录里（漂移由测试抓，不靠"同一份实现"）。

> 顺带一条判据：跨边界"打包"这类改动，mock 测试永远发现不了上面这种**同一文件既是被打的入口又是被 import
> 的模块**的副作用；必须真打一次、真起一次（AGENTS.md「验证真实性」组 3 说的正是这个）。

## 还差什么才算能用

- `GET /` 仍 404：`facet/web/dist/index.html` 不存在（本机从未 `npm run web:build`，`facet/web/dist` 与
  `web/dist` 都不在）。`/api/health` 200、`/api/whoami` = `owner@local`、`/api/fleets/*` 都通——
  也就是说**服务面是好的，只有静态面缺产物**。
- 发布形态要背的依赖树：`facet/cli/package.json` 现在只有 dsh / run-card 五个依赖；board 要 express +
  `better-sqlite3`（原生模块，按平台预编译）+ gateway/supply-store 一串。原生模块进 `dependencies` 就意味着
  `npm i -g` 必须在该平台编译成功——这是 5.4 干净装冒烟才能回答的问题，本机 8GB + 不能 build，答不了。

## 判据 → 决定：走 5.3 降级

- **不落地 5.2**：`scripts/build-facet-cli.mjs` **未改**，`dist/board/` 目标不增，`facet/cli/package.json`
  不动。理由：本机不能 web build（静态面出不来）、不能跑干净 `npm pack` 装冒烟（5.4 无法验证），
  且发布要背原生依赖树——在没验证过 5.4 的情况下把 `dist/board/` 写进 `files`，等于给用户一个
  "装得上但起不来"的包。
- **落地 5.3**：`facet board` 的入口探测是 `FACET_BOARD_ENTRY` → `dist/board/index.js`（bundle）→
  `facet/index.js`（仓内）。三者都找不到时如实报（`facet/cli/facet.js:5424` 起的原文）：
  ```
  facet board 找不到可起的服务入口——本地看板没有起来（这不算「已启动」）。
    · 仓内运行：在仓库根目录跑 node facet/cli/facet.js board（服务入口 facet/index.js）
    · 发布形态：需要一个带 board 资源的完整包（含 dist/board/index.js），或重新 npm pack 构建
    · 显式指定：FACET_BOARD_ENTRY=<服务入口路径>
  ```
  不假装可用、不静默改用别的入口。同理，页面壳缺失时（`facet/cli/facet.js:5442`）在起服务前就说
  "页面壳缺失——SPA 未构建……API 可用，打开页面会 404"，而不是让人打开一个空白页再猜。

## 重开条件

CI 具备 `web:build` + 能跑 `npm pack` 干净装冒烟时，把 `dist/board/` 目标（含上面的 json/模板清单）
加回来，并用本文件的四条缺口清单当验收表。

## 6.2 / 6.3 真机（2026-12-10 主会话补验）

- **6.3 单岗派活内核**：`createAcpChatRunner({harness:"doubao"})` 真起豆包 ACP，`runTask` 返回 `{text:"收到", stopReason:"end_turn", facetSessionId:true}` —— board 的 runner 直通真 ACP。
- **6.2 派发闭环**：真 Express app + 真 fleets.db + `POST /api/fleets/:id/wave/dispatch` → 真 doubao ACP runner → 任务落 real ledger（`wave-2026-12-09-01 / tiny:blocked`），gate 真判（fixture 未真完成 → acceptance fail → **blocked，不假 pass**）。board→tide→ACP→ledger→gate 全链真机通。

## 6.5 本地 Steel 实测（2026-12-10 主会话）

- **本地 Steel 真跑通**：`git clone steel-browser && npm install && npm run dev`（+`CHROME_EXECUTABLE_PATH` 指宿主 Chrome +`ENABLE_COMMANDS_API=true`）→ `/v1/health` ok、建 live session、A 形态 `commands` navigate 到 example.com 成功。**无 Docker、无第二份 chromium**（复用宿主 Chrome）。
- **broker A 形态修两点真 bug**：① Steel 失败时 `error` 是对象，原 `reason: f.error` 打出 `[object Object]` → 改取 `err.message`；② Steel 的 `wait{text}` 本版本不可靠（example.com 有 "Example Domain" 仍 10s timeout）→ `assertText` 改发 `snapshot` + broker 侧子串匹配。broker 单测 12/12。
- **6.5 未过的真因**：`facet board` 的 SPA 需要 `facet/web/dist`（构建产物）；未构建时只回 `index.html`+`/src/main.tsx`（Vite dev 形），Steel 打开是空页。本地构建被 8GB 规则禁（禁止 vite build）。故 6.5 需一个带 `facet/web/dist` 的形态（CI/集群镜像/用户本机 build）。API 面全通，只差前端产物。

## 6.5 通过（2026-12-10 主会话，本地 Steel + 本地构建）

用户裁定 facet 为本地用，允许本地构建。`npm --prefix facet/web run build`（补了 chat-kit 源别名）→ `facet/web/dist` 产出。本地 Steel（`npm run dev`+宿主 Chrome）打开 `http://127.0.0.1:3210/#/fleets`，经 facet broker A 形态（`POST /api/browser/run`）跑 5 步：
`goto → waitFor → assertText 验收队 → assertText "Open a wave" → screenshot` → **status: pass**（page title "My teams · 谦面 Facet"，ran 5）。截图见 `board-6.5-screenshot.png`（真 board：谦面 Facet 顶栏、验收队 fleet 卡、Open a wave 按钮、Tasks/Posts/Edges 面板）。

顺带修真 bug：`boardWebDist` 候选 `facet/web`（源码 index.html 引用 /src/main.tsx）会遮蔽 `facet/web/dist` → 改为检测到 source shell 就跳过、优先真 dist。

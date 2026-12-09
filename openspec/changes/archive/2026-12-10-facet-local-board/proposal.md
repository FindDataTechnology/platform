# Proposal

## Why

facet 的定位是**可本地部署、不依赖云端、与外部 harness 解耦**的执行底座。但今天用户装完 facet（纯 CLI 用户，或本地部署）后，**没有任何办法进入一个看板去派发和管理任务**——`facet chat` 是一轮对话、tide 是命令行、`FleetsView` 藏在登录墙后。对"本地部署客户"这类用户，「进入看板 → 派活 → 看进度」这条路不存在。

实测现状（2026-12-09）：

- **facet 已有自己的服务** `facet/index.js`：能本地起（`AUTH_MODE` 未配置时 boot 成匿名面），挂着 `/api/fleets*`（舰队 CRUD，写自己的 `fleets.db`）、`/api/session`（宿主会话，**仅 dsh**）、`configureWaveLedgerDb(fleets.db)`（wave 读面已接）。但注释明写 **"Organization only — nothing here dispatches"**：能看，不能派。
- **facet 已有自己的 SPA** `facet/web`（`@` alias 直指主 web 的组件，单源复用），含 `#/fleets` 组织面（FleetsView，复用共享 `ConsoleBody`，wave 泳道块已渲染）。但 `viewFromHash` 把 `#/fleets` 门在登录后（`user ? "fleets" : "intro"`）——**本地无登录 ⇒ whoami 回 `email:null` ⇒ 舰队页不可达**。
- **tide 派发引擎纯本地**：`dispatchOffered`/`runConductorRound` + wave-ledger（SQLite）+ 子进程调 `facet chat --harness acp --json`（`tide-run-backlog.mjs:219`，已真跑）。台账在 `~/.facet/tide.db` 或 facet 的 `fleets.db`。但**没有任何 UI 入口**。
- **ACP 已确定执行底座**：看板派发的回合必须经既有 ACP 链（`facet chat --harness acp` / tide runner），不新造执行器。

## What Changes

- **`facet board` 本地入口（1.b）**：一条命令起本地 facet 服务并以**免登录单用户**身份（`owner@local`，与平台 `authEnabled=false` 先例同源）打开 `#/fleets` 看板。身份回落规则；本地模式下 fleets 视图免登录可达。发布形态：**把 facet 服务打进 npm bundle**（扩展 `scripts/build-facet-cli.mjs` 增 board 目标），使 `npx facet board` 对 npm 用户可用，而不是只能仓内跑。
- **看板派发面（2.c）**：
  - **tide 波次派发**：facet 服务加写面路由（如 `POST /api/fleets/:id/wave/dispatch`），进程内用既有 `dispatchOffered`/conductor，读写**同一个** `fleets.db` 台账（不新造台账、不新造执行器）。
  - **单岗派活**：成员卡上给某岗位派一句话 → 子进程 `facet chat --harness acp --json`（与 tide runner 同一条 ACP 底座），一轮即结算；不是长期 cadence。
  - **任务级读面**：看板加「任务」块，读 task_ledger（gate 判定、卡点原因、事件流），复用 workbench 投影，与 wave 泳道（cluster 级）互补不重复。
- **诚实边界**：本地无 ACP agent / 无 provider 时，派发如实报缺（哪个二进制、哪把键），不冒充已派发；`/api/session` 托管车道仍是 dsh-only，board 的 ACP 回合走子进程，**不改托管车道**。

## Capabilities

### New Capabilities

- `facet-local-board`: 本地看板入口——`facet board` 以免登录单用户身份起 facet 服务并直达舰队面；npm 包携带该入口所需的服务与资源；本地模式身份回落规则明确。
- `facet-board-dispatch`: 看板内的派发与任务管理——波次派发（复用 tide 引擎与同一台账）、单岗派活（经 ACP 子进程一轮）、任务级读面（gate/卡点/事件）；派发执行一律走既有 ACP 底座，不新造执行器。

### Modified Capabilities

（无。`board` 子命令作为新能力 `facet-local-board` 的一部分声明，不改既有 `facet-editor-cli` 的 list/search/install 行为；其 help 目录登记随 `facet-cli-machine-surface` 的 COMMANDS 表落地。）

## Impact

- **代码**：`facet/cli/facet.js`（`board` 子命令：spawn facet 服务 + open 浏览器）；`facet/index.js`（本地身份回落 owner@local；波次派发/单岗派活写面路由，或抽出 `facet/board-dispatch.js`）；`facet/web/src/App.tsx`（本地模式 fleets 免登录可达）；`facet/web/src/FleetsView.tsx`（派发入口 + 任务块）；`scripts/build-facet-cli.mjs`（board bundle 目标 + files 清单）。
- **数据**：复用 `facet fleets.db`（wave-ledger 同一库）；无新库、无迁移。
- **依赖**：ACP 子进程依赖本机已装 ACP agent（claude-code-acp / claude-agent-acp）与 provider（BYOK）；缺失时如实报缺。前端验收依赖 `facet-browser-capability-domain` 的 Steel 浏览器（broker A 形态 `browser-steps`），不用 ego。
- **风险**：① npm bundle 扩服务 → 体积与构建复杂度上升（esbuild 已存在，模式可复用）；② 本地免登录身份的边界必须**只限 loopback 绑定**（`HOST=127.0.0.1`），绝不能把 `owner@local` 暴露到非 loopback；③ 派发路由是**写面**，须与既有 facet 舰队的 owner 语义一致（本地单用户即 owner），不得绕过 `canSee` 授权；④ 单岗派活走子进程 ACP，需如实回传 stopReason/失败，不能把"进程起了"当"派成了"。

# Design

## Context（2026-12-09 实测，paas-tide @ integrate/tide）

- `facet/index.js`：本地可起（`AUTH_MODE` 缺省 logto，无配置 boot 成匿名面，`/api/whoami` 回 `email:null`）。挂 `/api/fleets*`（`facets/fleets-routes.js`，写 `DATA_ROOT/fleets.db`）、`/api/session`（`session-routes.js`，**hosted 车道仅 dsh**，非 dsh 抛 `UNSUPPORTED_HARNESS`）、`configureWaveLedgerDb(DATA_ROOT/fleets.db)`（wave 读面同库）。**无派发写面**。
- `facet/web`：SPA 用 hash 路由；`viewFromHash` 中 `#/fleets` = `user ? "fleets" : "intro"`——登录后可达，本地匿名不可达。`FleetsView`（52KB）已渲染共享 `ConsoleBody` + wave 块，**owner 管理动作在同文件、组织 only**。
- tide 引擎：`server/tide-dispatch.js::dispatchOffered({waveId, agent, runner, limit, cwdForTask, …})`——**runner 由调用方注入**；`tide-run-backlog.mjs` 用子进程 `facet chat --harness acp --json` 实现 runner（真跑过）。wave-ledger 是 `lib/wave-ledger.js`，facet 已接同一库。
- 平台本地身份回落先例（`server.js:500`）：`authEnabled ? null : cellUserEmail || "owner@local"`——desktop/standalone 无登录时请求者即机主。facet 侧照抄同语义。
- npm 发布：`facet/cli/package.json` 的 `files` 只有 `dist/`；`scripts/build-facet-cli.mjs` 用 esbuild 把 CLI 及其 `../../lib/*` 打成单 bundle。**facet 服务（`facet/index.js` + express + gateway/*）不在包里**。

## Goals / Non-Goals

**Goals:** ①`facet board` 一条命令起本地看板，免登录直达 `#/fleets`；②看板能派发（tide 波次 + 单岗派活，均经 ACP）+ 看任务级进度；③npm 包携带该入口；④本地单用户身份只在 loopback 生效。

**Non-Goals:** 不改 `/api/session` 托管车道（仍 dsh-only）；不新造执行器（派发走既有 `dispatchOffered` + `facet chat --harness acp` 子进程）；不做长期岗位 cadence（单岗派活 = 一轮）；不改平台 `/api/dispatch`（岗位 handoff 那套属壹座，facet 本地不承接）；不做云端调整。

## Decisions

### D1. 本地身份回落：`AUTH_MODE` 未配置时 `resolveUser` 回 `owner@local`，且只在 loopback 绑定。

在 `facet/index.js` 造 `resolveUser` 处加一层：当 `!loginEnabled && HOST 是 loopback` 时，匿名请求 → `{ email: "owner@local", groups: [], via: "local" }`。仿 `server.js:500` 同语义。

- **安全边界（硬）**：该回落 MUST 仅在进程绑定 `127.0.0.1`/`::1` 时启用。若 `HOST` 非 loopback（有人把 facet 服务开到 0.0.0.0），回落 MUST 关闭并维持匿名/401——否则等于"免登录管理员暴露公网"。落地时读 `HOST` 环境（facet/index.js 已有 binding）；判据写成显式函数 + 单测（loopback→enabled，非 loopback→disabled）。
- `whoami` 在本地模式下回 `email:"owner@local"`，SPA 的 `#/fleets` 门（`user ? "fleets"`）自然通过，**不另改前端门**——一处身份回落同时解决 whoami 与视图可达。

### D2. `facet board` 命令：spawn facet 服务 + 打开浏览器。

```
facet board [--port 3210] [--no-open]
  → 定位 facet 服务入口（发布形态: dist/board/index.js；仓内: facet/index.js）
  → spawn node <entry>  env: HOST=127.0.0.1, PORT=<port>, FACET_DATA_ROOT=~/.facet/board-data（缺省）, AUTH_MODE unset
  → 等 /api/health 就绪 → open http://127.0.0.1:<port>/#/fleets
  → Ctrl-C / 进程退出 一并停服务
```
- 复用 CLI 既有的 `open`（darwin `open` / 其他 `xdg-open`）与 health-poll 模式（facet.js 已有 OAuth 回环与 e2e 的 health 探活先例）。
- 数据根：缺省 `~/.facet/board-data`（与 CLI 状态同级），可 `--data` 覆盖；不污染仓内 `data/`。

### D3. 派发写面：facet 服务内新模块 `facet/board-dispatch.js`，进程内调 tide 引擎。

```
POST /api/fleets/:id/wave/dispatch   body: { changes?: [...], limit?: n }
  → 波次存在则用其 waveId；否则 createWave({fleetId})
  → registerTideCard（每个 change 一张卡）
  → dispatchOffered({ waveId, runner: acpSubprocessRunner, limit, cwdForTask })
  → 返回逐任务结果（done/blocked/gate），如实
POST /api/fleets/:id/assign          body: { memberId, prompt, agent? }
  → 定位该 member 的来源 pack/role
  → spawn `facet chat --harness acp --json --pack <packId> --agent <role> --work <cwd> --prompt <prompt>`
  → 解析 JSON 行（ok/text/stopReason/sessionId），回传
```
- **runner 复用 tide-run-backlog 的 facetChatRunner 形状**（子进程 `facet chat --harness acp --json`），抽成共享小模块或直接参考其实现，不新造。
- **授权**：`canSee(user, fleet)` 既有判据沿用；本地单用户即 owner，不绕过它。
- **诚实**：无 ACP agent / 无 provider → 400/503 + 指名缺哪个二进制/哪把键；回合 stopReason 非 end_turn 或 ok:false → 如实回传，不记成功。
- 这些是**长动作**（一轮 ACP 可能分钟级）。v1 可同步等待（与 tide CLI 同姿态），API 返回逐任务结果；流式（SSE）留给后续——沿用 `/:id/stream` 已有的 SSE 模式作可选增强，不阻塞 v1。

### D4. 任务级读面：复用 workbench 投影，新 `task` 块。

`server/workbench/index.js::buildWaveView` 已是四问题投影（几波在跑/谁在做/卡在哪/做成啥），console 的 wave 块消费它。看板加一个**任务级**视图：读 `task_ledger`（`listTaskLedger`），渲染 taskId/change/status/gate 判定/卡点，对应 CLI `tide list/show` 的信息。作为 `FleetsView` 里的一个面板或 `#/fleets/<id>/tasks` 子视图。

- 与 wave 块（cluster 级泳道）**互补不重复**：wave 看簇，task 看单条。
- 数据源同一 `fleets.db`，不新库。

### D5. npm bundle 扩 board 目标 —— **spike 后降级（2026-12-10 实测）**。

`scripts/build-facet-cli.mjs` 已有 esbuild 打 CLI 的模式，原计划增 board 目标产出 `dist/board/index.js`（+ `dist/board/web/` + 所需 json 表），`files` 加 `dist/board/`，express 等放 `dependencies`（不内联）。

**spike 结论：技术可行，但发布形态过不了验收，按 5.3 降级，5.2 不落地。** 实测（命令、字节数、四次 ENOENT、真缺陷，见 `notes/board-bundle-spike.md`）：

- `npx esbuild@0.25.0 facet/index.js --bundle --platform=node --format=esm --target=node20 --packages=external` **成功**，2.1s，产出 2,377,859 字节；服务真起得来，`/api/health` 200、`/api/whoami` = `owner@local`。
- 但要发布，bundle 必须背一整套**按相对路径读的资产**：`lib/{runtime-profiles,harness-catalog,builtin-capabilities}.json`、`dsh-profile-template/`（22 文件）、`server/tool-discovery.js`、`chart-replay-allowlist.json`——漏一个就是用户机器上启动即崩。再加 express + `better-sqlite3`（原生，按平台预编译）与 gateway/supply-store 依赖树，而 `facet/cli/package.json` 现在只有 dsh / run-card 五个依赖。
- 静态面还缺产物：`facet/web/dist/index.html` 不在（本机从未 web build），`GET /` 404。本机 8GB **不 build** 且不能跑干净 `npm pack` 装冒烟 → **5.4 无法验证**。在没验证 5.4 的情况下把 `dist/board/` 写进 `files`，等于发一个"装得上但起不来"的包。
- 因此 `scripts/build-facet-cli.mjs` **不改**、`facet/cli/package.json` **不改**；`facet board` 改为**如实探测 + 如实报缺**：`FACET_BOARD_ENTRY` → `dist/board/index.js`(bundle) → `facet/index.js`(仓内)，三者皆无时给出三条前置（仓内运行 / 完整 bundle / 显式指定），页面壳缺失时启动前就说"SPA 未构建，API 可用、打开页面会 404"。
- **重开条件**：CI 具备 web build + 能跑 `npm pack` 干净装冒烟时，按 notes 里的资产清单把 `dist/board/` 目标加回，5.4 当验收。
- 顺带修的真缺陷（已修）：board-dispatch 原 `import ... from "../scripts/tide.mjs"`，打包后 tide 的 main guard 会命中并执行 CLI main（usage 打进服务日志）。改为 board-dispatch 自有 `facetChatArgs`/`facetLaunchCommand`，并用测试把所用 flag 钉在 `facet chat` 的 help 目录里。

风险仍在：facet 服务的依赖面比 CLI 大得多，esbuild 打包会引入原生依赖或动态 require 问题——本次 spike 正是把这类问题一次性摊开（见 notes）。

## Risks / Trade-offs

- **loopback 回落被误配成公网免登录管理员**：D1 的显式 loopback 判据 + 单测是唯一防线，必须做。
- **npm bundle 打服务**体积/兼容：D5 spike 先行，不通就降级并如实声明（不假装 `npx facet board` 随处可用）。
- **派发长动作阻塞 HTTP**：v1 同步等待可接受（与 CLI 同姿态），但超时长任务会撑住请求；用 tide 的 `turnDeadlineMs` 兜底 + 文档说明，后续 SSE 流式增强。
- **单岗派活与 tide worker 的重叠**：两者都用 ACP 子进程；单岗是"调一次某人"、tide 是"派一簇任务"，语义不同但底座同——共享 runner 实现，别写两份子进程封装。
- **前端改动只过 build 不算数**：FleetsView 改动必须过真实浏览器验收——走 Steel（`facet/browser-domain` broker 的 A 形态 `run({steps})`，判据是 `browser-steps` 的 pass/fail + 截图证据，`unknown` 不算过），不再用 ego。Steel provider 由 `facet-browser-capability-domain` 提供，其部署通电前该验收步标"待通电"，steps 脚本先入库、broker 单测覆盖，不阻其它任务。

## 迁移

- 纯增量：新命令、新路由、新面板、新 bundle 目标。无库迁移（复用 fleets.db）。本地数据根 `~/.facet/board-data` 首次运行自动建。

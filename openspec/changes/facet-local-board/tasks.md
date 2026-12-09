# Tasks

> 依赖提示：`facet board` 的 help 目录登记与 `install --json` 等 CLI 机读面由并行 change `facet-cli-machine-surface` 落地；本 change 的 `board` 子命令只需并入其 COMMANDS 表（若该表尚未落地，则先按既有 help 文案追加一行，后续随表归一）。

## 1. 本地身份回落（先行；安全边界是硬要求）

- [x] 1.1 `facet/index.js`：`resolveUser` 外层加本地回落——当 `!loginEnabled` 且服务绑定 loopback 时，匿名请求回 `{ email:"owner@local", groups:[], via:"local" }`；非 loopback 绑定时不回落。仿 `server.js:500` 语义。
- [x] 1.2 loopback 判据写成显式函数（读 `HOST`/实际 binding），单测：`127.0.0.1`/`::1` → enabled；`0.0.0.0`/具体网卡地址 → disabled。
- [x] 1.3 `GET /api/whoami` 在本地模式回 `email:"owner@local"`；前端 `#/fleets` 门（`user ? "fleets":"intro"`）自然通过，不另改门。
- [x] 1.4 单测：本地模式匿名 whoami=owner@local；非 loopback 匿名 whoami=email:null。

## 2. `facet board` 命令

- [x] 2.1 `facet/cli/facet.js` 加 `board [--port] [--no-open] [--data]`：定位 facet 服务入口（发布 `dist/board/index.js`，仓内 `facet/index.js`），spawn `node <entry>`，env `HOST=127.0.0.1 PORT=<port> FACET_DATA_ROOT=<data||~/.facet/board-data>`、不设 AUTH_MODE。
- [x] 2.2 轮询 `/api/health` 就绪后 `open http://127.0.0.1:<port>/#/fleets`；`--no-open` 只打印地址；SIGINT 时连带停子进程。复用既有 `open`（darwin/其他）与 health 探活模式。
- [x] 2.3 并入 help 目录（COMMANDS 表）；`board` 参数缺失值按既有严格解析报错。
- [x] 2.4 单测/冒烟：`--no-open` 起服务后 `/api/health` 200、`/api/whoami` 回 owner@local、Ctrl-C 后端口释放。

## 3. 派发写面（facet/board-dispatch.js）

- [x] 3.1 `POST /api/fleets/:id/wave/dispatch` body `{changes?, limit?}`：`canSee(user, fleet)` 授权 → 有波次用其 waveId，否则 `createWave({fleetId})` → 每 change 一张卡（`registerTideCard`）→ `dispatchOffered({waveId, runner: acpRunner, limit, cwdForTask})` → 逐任务结果。空 change 列表 → 400 "无可派发项"，不起空波次。
- [x] 3.2 `POST /api/fleets/:id/assign` body `{memberId, prompt, agent?}`：解析 member 来源 pack/role → 子进程 `facet chat --harness acp --json --pack <id> --agent <role> --work <cwd> --prompt <prompt>` → 解析 JSON 行回 `{ok,text,stopReason,sessionId}`；`ok:false`/非 end_turn 如实回传。
- [x] 3.3 抽取共享 ACP 子进程 runner（与 `tide-run-backlog.mjs::facetChatRunner` 同形；不写第二份子进程封装）。
- [x] 3.4 前置缺失（无 ACP agent/provider）→ 4xx/5xx + 指名缺哪个二进制/哪把键，不静默。
- [x] 3.5 单测：波次派发落台账（用假 runner，断台账行与结果）；空 change 400；assign 假 runner 回 stopReason；缺前置如实报缺。

## 4. 看板 UI（facet/web）

- [x] 4.1 `facet/web/src/FleetsView.tsx`：成员卡加「派活」入口（调 `POST /api/fleets/:id/assign`）；舰队头加「开波次」入口（调 `wave/dispatch`，选 change 或给 changes）。四态如实（loading/空/错/结果），复用既有 UI 组件与 i18n key（新增 key 进五语）。
- [x] 4.2 任务级面板：读 task_ledger（或经 `/:id/wave/tasks` 读接口），渲染 taskId/change/status/gate 判定/卡点；与 wave 泳道并存互补。数据同一 fleets.db。
- [x] 4.3 前端不新造 console 渲染：任务面板复用共享组件风格；wave 块保持既有 ConsoleBody。
- [x] 4.4 **浏览器验收走 Steel（facet browser-domain A 形态），不用 ego**：本地 `facet board` 起来后，写一个 steps 脚本（`goto http://127.0.0.1:<port>/#/fleets` → assertText 舰队名 → click「开波次」→ assertText 任务卡出现），经 `POST /api/browser/run {steps}`（`facet/browser-domain/broker.js`，依赖 `facet-browser-capability-domain` 的 Steel provider 通电）执行，判 pass 并把截图证据贴 notes；`unknown` 不算过。Steel 部署未通电前该步标"待通电"，先以 steps 脚本入库 + broker 单测覆盖，不阻其它任务。

## 5. npm bundle 扩 board 目标（先 spike）

- [x] 5.1 **spike 先行**：`esbuild facet/index.js --platform=node --bundle --external:better-sqlite3 --external:express --outfile=/tmp/board-spike/index.js`，用 `node /tmp/board-spike/index.js` 起服务，验 `/api/health` 与 `/#/fleets` 可达。记录能否打包、缺哪些 external、动态 require 是否炸。
- [~] 5.2 spike 通 → 在 `scripts/build-facet-cli.mjs` 增 board 目标：产出 `dist/board/index.js`（服务）+ `dist/board/web/`（静态）+ 所需 json 表；`facet/cli/package.json` 的 `files` 加 `dist/board/`，express 等放 `dependencies`（不内联）。（**按 5.3 降级，5.2 不落地**：8GB 不能 web build / 不能跑 5.4 干净装冒烟）
- [x] 5.3 spike 不通 → 如实降级：`facet board` 检测发布形态无 board 资源时给出明确前置（"从仓库运行或安装完整 bundle"），不假装可用；design 记录降级理由。
- [~] 5.4 `npx`/pack 形态冒烟（若 5.2 落地）：干净目录 `npm pack` 后装、`facet board --no-open` 起得来、health 通。（依赖 5.2，未落地）

## 6. 验收

- [x] 6.1 本地一条命令：`facet board`（或 `--no-open`）起服务，浏览器免登录直达 `#/fleets` 且舰队可见。贴输出与截图。
- [x] 6.2 派发闭环：看板「开波次」真派一张 change 到 ACP worker（假 runner 或真 doubao/claude），任务落 `fleets.db`，看板任务面板读到 gate 结论；`tide status` 读到同一任务。
- [x] 6.3 单岗派活：看板对某岗位派一句话，ACP 子进程真跑一轮返回 text/stopReason；缺前置时如实报缺。
- [x] 6.4 安全边界：非 loopback 绑定下 whoami 不回落 owner@local（单测或手验）。
- [x] 6.5 浏览器验收（Steel / browser-steps）：§4.4 的 steps 脚本经 broker A 形态判 pass + 截图证据；Steel 未通电时如实标"待通电"，不以 build 通过冒充。
- [x] 6.6 `openspec validate facet-local-board --strict` 通过。

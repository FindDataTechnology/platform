# live-stage · 新主机接入四步（装 pack → invite → join → onboard 卡）

> 目标：一台没被打通过的 Windows 机器，从「什么都没有」到「pack 装好、进 fleet 账本、常驻、被验证过」。
> 第 0 步把 pack 铺上（`ops/install-live-stage.ps1`）；第 1/2 步 `fleet invite → fleet join` 把节点接进账本并常驻；
> 第 3 步一张 onboard 工作卡做「体检 → 缺就装 → 拉起 → 验收」。谁都不用 ssh 进去手搓。

## 第 0 步：装 pack（`ops/install-live-stage.ps1`，裸机首装）

前置：Windows + Node 18+（PATH 里要有 `node`）；弹幕 fetcher 另需 Python 3.8+（有就一起装依赖，没有只警告）。

先把仓库里的 `live-stage/` 目录放到目标机（`git clone` 或解 tgz 都行），例如 `C:\facet\live-stage-src\live-stage`，然后一条命令：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File C:\facet\live-stage-src\live-stage\ops\install-live-stage.ps1 `
  -StageRoot D:\live-stage -RoomId <抖音直播间房号>
# 可选：-PythonExe <python.exe>  -TaskPrefix fd-live  -NpmRegistry <url>  -PipIndexUrl <url>  -SkipDeps  -SkipPip  -NoTasks  -Force
```

脚本做的事（都幂等）：

- 铺分层代码到 `-StageRoot`：`server pages scripts ability content ops work-cards fetcher` + `README.md ONBOARD.md FLEET-NODE.md`（不含 `test/`）；已有 `server\server.mjs` 默认跳过不覆盖，`-Force` 才覆盖代码层；
- 建运行态目录：`out videos cache\tts chrome-profile config`；
- 写配置：`config\room.txt`（`-RoomId`）、`config\python.txt`（`-PythonExe` 优先，否则 PATH 的 python，否则 `%LOCALAPPDATA%\Programs\Python\Python3*\python.exe`）；`config\llm.env` 只在缺失时写一份 `LLM_ENABLED=0` 模板，不碰已有密钥；
- 装依赖：`npm install --prefix <StageRoot> --no-package-lock --no-save playwright-core msedge-tts qrcode`（默认 `https://registry.npmmirror.com`）；fetcher 的 python 包先测 import，缺了才 `pip install -r fetcher\requirements.txt`（默认清华源）；
- 注册 4 个计划任务 `fd-live-{server,board,fetcher,brain}`（登录用户、交互会话、ONLOGON、`cmd /c <StageRoot>\ops\run-*.bat`）；已存在的任务跳过不重建；
- 跑 `ops\doctor.mjs` 打出体检；末行是 `INSTALL_OK root=… code=… deps=… tasks_created=… tasks_existing=… doctor_exit=…`（失败为 `INSTALL_FAIL …`，退出码非 0）。

装完之后两件人工事：

1. 填 `<StageRoot>\config\llm.env`：`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`，`LLM_ENABLED=1`（热加载，不用重启 brain）。不填时大脑退化为「固定语料 + 待补」，doctor 会标红但不影响起服务。
2. 拉起四个任务：`schtasks /Run /TN fd-live-server`（同 `-board` `-fetcher` `-brain`），然后 `http://127.0.0.1:8787/stage.html` 与 `http://127.0.0.1:8788/api/state` 应 200。

> **布局说明**：新装机器用分层布局（`<StageRoot>\server\server.mjs`、`<StageRoot>\ops\doctor.mjs`、`<StageRoot>\fetcher\run_fetcher.py`）；
> win-admin 线上仍是旧扁平布局（`D:\live-stage\*.mjs`）。仓内 `ops/run-*.bat`、`ops/restart-*.ps1`、`server/board.mjs`、`ops/doctor.mjs`、`ops/live-stage-watch-tool.mjs`
> 都按「分层优先、回退兼容旧扁平」解析，两套布局都能跑。

## 第 1 步：控制端出接入串（`fleet invite`）

```bash
facet fleet invite --config <fleet.json> --node <新主机 node id> --space live-stage \
  --capabilities windows,live-stage-onboard [--expires-min 60] [--json]
# 输出 fleet-invite/1：ticket = facet-join/1.<base64url>（含 workUrl/node/space/capabilities/expiresAt）
```

字段与校验见 `docs/facet-fleet-cli.md`（fleet invite/join 一节）。接入串当前是无状态的（只看有效期）。

## 第 2 步：目标机 `facet fleet join`

```powershell
facet fleet join --ticket "facet-join/1.…" --config C:\facet\fleet.json --json
```

- 写出 `facet-fleet/1` 配置（node 段带 workUrl/node/space/capabilities）；
- Windows 上同时写 `<configDir>\fleet-node.cmd`（`cmd :loop` 守着 `fleet node up`）并注册/启动登录时触发的计划任务 `FacetWorkNode`；
- join 完 `fleet status`/`fleet work nodes` 里应看到该节点心跳。

## 第 3 步：onboard 卡（`live-stage-onboard`，一次性 harness 卡，缺就装）

`work-cards/live-stage-onboard.card.json`：`requires.kinds=["harness"]` + `capabilities=["live-stage-onboard"]` + `node=<目标节点>`，
`acceptance`: `command-succeeds` + `output-contains: ONBOARD_OK`，无 `cadence`（一次性）。

卡片 prompt 现在是**四段**：

1. **体检**：两类布局都认——旧扁平 `D:\live-stage\server.mjs` 存在，或分层 `D:\live-stage\server\server.mjs` + `D:\live-stage\ops\doctor.mjs` 都在；
2. **缺就装**（仅缺失时）：找 pack 源里的安装脚本（`$env:LIVE_STAGE_SRC\ops\install-live-stage.ps1` 或 `C:\facet\live-stage-src\live-stage\ops\install-live-stage.ps1`），
   跑 `powershell -NoProfile -ExecutionPolicy Bypass -File <脚本> -StageRoot D:\live-stage -RoomId 2788600426`；都找不到就记「缺 pack 源」；
3. **拉起**：四个 `fd-live-*` 计划任务，`schtasks /Query` 不是 Running 的 `schtasks /Run`，等 3~5 秒再看；
4. **探活**：`http://127.0.0.1:8787/stage.html` 与 `http://127.0.0.1:8788/api/state` 是否 200。

全过 → 最后一行 `ONBOARD_OK <汇总>`；任一没过 → `ONBOARD_BLOCKED <缺什么>`（且不得出现 `ONBOARD_OK` 成功标记）。

- **谁执行**：节点自己注册的 harness executor——`fleet node up` 在有 `FACET_WORK_ACP_SPEC`（机器级环境变量或 fleet.json 的 `acpSpec`）
  时会注册 `doubao-acp` harness（心跳里 `harness: doubao-acp`）；卡片据此在**目标机本地**用 ACP 会话跑卡片里的 prompt。
- **为什么要在 fleet.json 的 capabilities 里带 `live-stage-onboard`**：引擎按 `kinds` + `capabilities` 匹配 executor（`packages/facet-kernel/src/work.js` `createExecutorRegistry.match`），
  不带这个能力 executors 匹配不上，卡会被 `settleNotExecuted(no_executor)` 直接判死。
- **声明**（控制端一条命令）：

```bash
facet work declare --card live-stage/work-cards/live-stage-onboard.card.json \
  --store "$FACET_WORK_PG_URL" --space live-stage --json
```

> 注意：`declare` 对已存在的同 id 卡是幂等的（原样返回、不更新）。所以同一台节点重声明新版卡、或换一台节点声明时，
> 复制一份卡改 `id`（如 `live-stage-onboard-<node>`）和 `requires.node` 再 declare；台账里已有一条旧版 `live-stage-onboard`（win-admin，已 committed）。

## 缺口（2027-01-01 现状）

已闭合：

- `doctor.mjs`、`board.mjs`、`board.html`、`run-board.bat` 已进仓（分层版，去 `D:/live-stage` 硬编码）；
- `ops/run-*.bat` 全部改成相对 `%~dp0..` 的分层启动；新增 `ops/restart-brain.ps1`、`ops/restart-fetcher.ps1`（`restart-server/restart-hall` 也去掉了盘符硬编码）；
- 弹幕 fetcher 进仓 `live-stage/fetcher/`（`run_fetcher.py` supervisor + DouyinLiveWebFetcher 精简源码，不含 `protoc.exe` 与图片，~1.8MB）；
  `OUT` 走 `LIVE_STAGE_ROOT`（默认 `<StageRoot>/danmaku.jsonl`），房号由 `run-fetcher.bat` 传（`config\room.txt` → `LIVE_ROOM_ID` → 默认房号）；
- `ops/install-live-stage.ps1` 已在 win-admin 的测试根（`D:\live-stage-it2` / `D:\live-stage-it3`，跑完即删）实测：铺代码、npm 依赖（npmmirror）、python 探测、建 `fdtest-*` 任务、doctor、以及用安装产物里的 `ops/run-server.bat`/`ops/run-board.bat` 起 18787/18788 均 200；幂等重跑 `code=skipped`。

仍缺（诚实清单）：

1. `fleet join` 生成的 `fleet-node.cmd` 还没带 `FACET_WORK_TOOL_*`（值守卡 `kinds=tool` 需要）——裸机要手工在 `fleet-node.cmd` 顶部补 `FACET_WORK_TOOL_ENDPOINT/NAME/CAPABILITIES/TIMEOUT_MS` 4 行，或等 `fleet join` 支持 `--tool-*`；
2. `config\llm.env` 的密钥与 `config\room.txt` 的房号仍需人工给（不入仓）；
3. 还没有第二台干净的 Windows 机实机走通 invite→join→install→onboard 卡整条链路；
4. win-admin 线上仍是旧扁平布局，未迁到分层布局（两套布局兼容并存）。

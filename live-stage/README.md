# live-stage — 直播舞台（进仓副本）

在直播机上真跑过的直播舞台源码，按职责分层收进本仓。直播行为本身没有改动；改的是
「从一台 Windows 机器的磁盘」变成「可评审、可机检、可在另一台机器复现的仓内源码」。

## 分层

| 目录 | 内容 |
|---|---|
| `server/` | 服务端与大脑：`server.mjs`（舞台页/布局服务）、`brain.mjs`（弹幕 → 讲解 → 导演）、`caster.mjs`（Chrome CDP 抓帧）、`hall.mjs`（会场/扫码入场）、`intro.mjs`（语料与讲解）、`tts.mjs` |
| `pages/` | `stage.html`（字幕舞台）、`cast.html`（浏览器上屏）、`video.html`（片库播放）、`meeting.html`（会议），另有 `demo.html`、`phone-mock.html` |
| `ability/` | 能力包：`stage-present`（画布与安全区）、`voice-tts`、`intro-corpus`、`meeting-presence`、`meeting-stt` |
| `content/` | 语料与配方：`active.json` 指向 `corpora/<版本>.json`，`scenes/<场景>.json`，`recipes.json`、`schema.json` |
| `scripts/` | 导演与场景装配：`director.mjs`、`browse.mjs`、`setup-*-scene.mjs`、`lint.mjs`、`check-repo-hygiene.mjs` 等 |
| `ops/` | Windows 启动与运维脚本（`*.ps1` / `*.bat`）：`install-live-stage.ps1`（裸机首装）、`run-*.bat`（分层相对路径启动）、`restart-*.ps1`、`doctor.mjs`（体检）、`live-stage-watch-tool.mjs`（fleet 值守工具） |
| `fetcher/` | 弹幕 fetcher（Python）：`run_fetcher.py`（常驻 supervisor：查开播状态→连 WS→看门狗重连）、`liveMan.py` 等 DouyinLiveWebFetcher 精简源码；弹幕写 `<LIVE_STAGE_ROOT>/danmaku.jsonl`，依赖见 `requirements.txt` |

## 四个面（舞台页 / 浏览器场景 / 片库 / 入场页）

所有命令在**仓根**执行（`node live-stage/...`）。运行态文件（`hall-sessions.json`、`hall-leads.jsonl`、
`followups.jsonl`、`out/`、`videos/`、`hall-config.json`）都在 `live-stage/.gitignore` 里，不入仓。

| 面 | 启动 | 地址 | 外部依赖 |
|---|---|---|---|
| 舞台页 | `node live-stage/server/server.mjs`（端口默认 8787，被占时 `STAGE_PORT=<端口>`；运行态根 `LIVE_STAGE_ROOT`，默认 `live-stage/`） | http://127.0.0.1:8787/stage.html | 无（纯 node http）；OBS 用浏览器源指向该地址即可上屏 |
| 浏览器场景 | `node live-stage/server/caster.mjs`（CDP 端口默认 9222，可用 `CDP_PORT` 覆盖；与舞台页同用 `LIVE_STAGE_ROOT`），再 `node live-stage/scripts/browse.mjs <script>` | 帧写 `<LIVE_STAGE_ROOT>/out/cast.jpg`；OBS BrowserCast 读 http://127.0.0.1:8787/cast.html | Chrome CDP 9222（`ops/start-chrome-cdp.bat` 的 `--headless=new --remote-debugging-port=9222`）+ `playwright-core` |
| 片库 | 由 `server.mjs` 提供 | http://127.0.0.1:8787/video.html?id=<片名> | 片库文件放 `live-stage/videos/`（不入仓）；播放用 `ops/play.ps1`（Windows MCI）或浏览器 `<video>` |
| 入场页 | `HALL_BASE=https://<公开基址> node live-stage/server/hall.mjs`（或写 `live-stage/hall-config.json` 的 `publicBase`） | http://<主机>:<HALL_PORT，默认 8790>/ | 公开可访问的基址（HTTPS 反代或内网穿透）；`qrcode`（仅 `/qr.png`）；语料经 `ability/intro-corpus` 门面 |

各面要点：

- **舞台页** — `server/server.mjs` 监听 `127.0.0.1:${STAGE_PORT:-8787}`（`127.0.0.1` 绑定），静态面按代码树解析（`pages/stage.html`、`pages/cast.html`、`pages/video.html`、`pages/meeting.html`、`scripts/layout.js`、`ability/stage-present/runtime.js`、`ability/stage-present/profiles.json`）；
  运行态（`out/`、`videos/`、`state.json`）写 `LIVE_STAGE_ROOT`（默认 `live-stage/`）。
  字幕舞台由 `brain.mjs` 驱动（弹幕 → 讲解 → 导演），讲解文本来自 `content/active.json` 指向的语料版本。
- **浏览器场景** — `caster.mjs` 用 `chromium.connectOverCDP("http://127.0.0.1:9222")` 抓帧写 `out/cast.jpg`；
  `scripts/browse.mjs <script>` 按 `scripts/scripts.json` 的步骤在真 Chrome 里 goto / click / scroll / wait。
- **片库** — `video.html?id=<片名>` 由 `server.mjs` 从 `videos/` 取流；`brain.mjs` 监听 `ended=true` 后收回字幕舞台。
- **入场页** — `hall.mjs` 的公开基址只认 `HALL_BASE` 环境变量或 `hall-config.json` 的 `publicBase`；
  两者都没有 → 非零退出、不监听端口（错误信息点名缺哪项）。`LIVE_STAGE_ROOT` 默认 = `live-stage/`（相对仓根），
  `HALL_PORT` 默认 8790，`HALL_LEADS_TOKEN` 保护 `/api/leads`。

### 外部依赖与 BLOCKED 约定

| 依赖 | 用在哪一面 | 缺了会怎样 |
|---|---|---|
| OBS（浏览器源） | 舞台页 / 浏览器场景 / 片库 | 页面起得来但上不了屏 → 该面标 `BLOCKED: 缺 OBS` |
| Chrome CDP 9222 | 浏览器场景（caster / browse） | `caster.mjs` 循环打印 `wait chrome` → `BLOCKED: 缺 Chrome CDP` |
| TTS（`msedge-tts`，`ability/voice-tts`） | 舞台页（讲解配音） | 无语音、字幕仍在 → `BLOCKED: 缺 TTS` |
| 知库端点（`KNOWLEDGE_ENABLED=1` + `KNOWLEDGE_MCP_URL`） | 弹幕讲解：固定语料未命中时经 `ability/intro-corpus/knowledge.mjs` 补查永忆/知库（`server/intro.mjs` `answerAsync` → `brain.mjs` decide），命中带 `sourceLevel: "kb"` 与出处，查不到如实回退 | 回退本地语料记为待补（`sourceLevel: "local-corpus"`、`kbFallback`、话术注明不算知库答案） → `BLOCKED: 缺知库端点` |

### 现状（迁移边界）

- 已全部去机器绝对路径默认值（`D:/live-stage`）：`server/` 的 hall/intro/server/caster/brain、`scripts/` 的 browse/director/explain/pregen、`ability/` 的 voice-tts/intro-corpus/meet/probe-live。
  代码/配置（pages、persona、catalog、profiles、tts/intro 实现）按代码树解析；运行态（`danmaku.jsonl`、`state.json`、`out/`、`cache/tts`、`videos/`、`followups.jsonl`）一律跟 `LIVE_STAGE_ROOT`（默认 `live-stage/`）。
  静态机检：`live-stage/test/repo-layout.test.mjs` 断言 test/ 之外源码无 `D:/live-stage` 字面值、相对 import 无断链。
- 仍依赖 Windows 本机程序（非路径问题）：`ops/play.ps1`（MCI 放片，由 `brain.mjs` 经 powershell 调用）、OBS WebSocket 4455（`director.mjs`）、`msedge-tts`（`server/tts.mjs`）。

## 卫生检查

```bash
node live-stage/scripts/check-repo-hygiene.mjs
```

- 六层目录齐全且非空；
- 不含 `node_modules/`、`videos/`、`hall-sessions.json`、`hall-leads.jsonl`、`*.bak` 等体积物与运行态文件；
- 文本文件里不出现内网地址段字面值。

## 语料版本

`content/active.json` 指向 `content/corpora/` 下真实存在的版本名（当前 `live.v1`、`hall.v1`）。

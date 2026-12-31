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
| `ops/` | Windows 启动与运维脚本（`*.ps1` / `*.bat`） |

## 四个面（舞台页 / 浏览器场景 / 片库 / 入场页）

详见后续补全的启动文档：每一面的启动步骤与外部依赖（OBS、Chrome CDP、TTS、知库端点）。

## 卫生检查

```bash
node live-stage/scripts/check-repo-hygiene.mjs
```

- 六层目录齐全且非空；
- 不含 `node_modules/`、`videos/`、`hall-sessions.json`、`hall-leads.jsonl`、`*.bak` 等体积物与运行态文件；
- 文本文件里不出现内网地址段字面值。

## 语料版本

`content/active.json` 指向 `content/corpora/` 下真实存在的版本名（当前 `live.v1`、`hall.v1`）。

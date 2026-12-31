---
stories: [S-live-stage-server-runnable, S-live-ability-contract-in-repo]
---

# live-stage-server-in-repo — 舞台服务分层仓内可起 + 能力契约自检在仓内可跑

## Stories

- `S-live-stage-server-runnable` — 舞台页服务在分层仓内直接可起，静态面按代码树解析，运行态写 `LIVE_STAGE_ROOT` 且端口可由 `STAGE_PORT` 覆盖；caster / browse 去盘符，CDP 端口可用 `CDP_PORT` 覆盖
- `S-live-ability-contract-in-repo` — 能力契约自检（4 能力 × 4 频道矩阵 + 门面真加载）在分层仓内直接可跑，voice-tts 门面按代码树找到 `server/tts.mjs`

## 为什么

直播舞台的 22 条仓内测试已覆盖舞台服务真起（HTTP 200、运行态写临时根不写代码树）、
caster/browse 去 `D:/live-stage` 与内网字面值、能力契约三份自检真子进程通过；
但这两条 ready 故事一直没有 change 载体与验收声明，blueprint 里链接是空的。本 change 把已经跑通的能力正式挂到故事上。

## 做什么

1. **舞台服务真起（A1–A2）**：`live-stage/server/server.mjs` 用 `STAGE_PORT`/`LIVE_STAGE_ROOT` 起服务；`/stage.html`、`/layout.js`、`/ability/stage-present/runtime.js`、`/layout.json`、`/state` 均 200；`POST /api/state` 落运行态根；源码无盘符路径、无内网 IP 字面值。
2. **caster（A3）**：`live-stage/server/caster.mjs` 运行态根跟 `LIVE_STAGE_ROOT`、CDP 端口可用 `CDP_PORT` 覆盖，源码无盘符/内网字面值。
3. **browse（A4）**：`live-stage/scripts/browse.mjs` 按文件位置解析仓内 `scripts/scripts.json`（任意 cwd 可跑），无参退出码 2 并列出脚本名。
4. **能力契约（A1）**：`node live-stage/ability/tests/test-ability-contract.mjs`、`test-meeting-channel.mjs`、`test-meeting-presence.mjs` 真子进程全部通过，`live-stage/test/ability-contract.test.mjs` 可在 `node --test live-stage/test/` 下复跑。

## 验收

- `node --test live-stage/test/stage-server.test.mjs live-stage/test/ability-contract.test.mjs` 全绿；整套 `node --test live-stage/test/` 22/22 绿。

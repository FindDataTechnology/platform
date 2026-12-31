---
stories: [S-live-safety-zone]
---

# live-stage-safety-zone — 安全区预设切一份、页面自动重排等比缩放、OBS 源不重载

## Stories

- `S-live-safety-zone` — 直播频道预设 douyin-phone 经 `POST /api/layout` 切到 douyin-pc 后页面按新安全区重排并整体等比缩放，OBS 源不重载、连接不断；任一预设生效时标题/正文/字幕块全部落在安全矩形内且无越界像素

## 为什么

`ability/stage-present/profiles.json` 有 live 4 个预设（douyin-phone / douyin-phone-tall / douyin-pc / full），
`runtime.js` 每 1 秒轮询 profiles、写 `--safe-*` CSS 变量并 `scaleCanvas()`；`director.mjs layout` 分支只
POST `/api/layout` 不调用 OBS 方法。但现场发现真实缺口：`server.mjs` 的 `setLayout()` 把当前预设/自定义安全区
**直接写回代码树 `ability/stage-present/profiles.json`**（`LAYOUT = ROOT/layout.json` 定义了却没用），
既污染仓内档案，又让运行态切换在测试/生产间串写；且这条故事没有测试与 change 载体（links.changes 空）。

## 做什么

1. **修复运行态分离**：`server.mjs` 新增 `readOverride()` 读 `LIVE_STAGE_ROOT/layout.json`，`readProfiles()` 把
   代码树默认档案与运行态 `channels.<ch>.current` / `profiles.<preset>` 四边覆盖合并；`setLayout()` 只原子写
   运行态 `ROOT/layout.json`，绝不改代码树 `profiles.json`；`/ability/stage-present/profiles.json` 改为返回合并后的有效档案。
2. **A1 预设切换**：真起 `server.mjs`（临时 `LIVE_STAGE_ROOT`）断言 `/layout.json` 初始 douyin-phone(170/660/44/44)
   → POST `{preset:"douyin-pc"}` 返回 110/170/40/40，`/layout.json` 与 `/ability/stage-present/profiles.json`
   的 live.current 均为 douyin-pc，运行态 `layout.json` 落盘，代码树 `profiles.json` 字节不变；自定义四边覆盖
   `{preset:"douyin-phone",top:180,bottom:700,...}` 同样只写运行态并生效；非法 preset/channel 返回 400 且不改状态。
   页面侧源码断言：runtime.js 轮询 `profiles.json?t=...`、apply 写 `data-layout`、scaleCanvas 写 `scale(...)`、无 location.reload；
   director.mjs layout 分支仅 fetch `/api/layout`、无任何 `await call(`（不碰 OBS）。
3. **A2 四预设几何**：真 headless Chrome(159) 1080×1920 打开 `stage.html` 并灌真实回答，逐一 POST 切换
   douyin-phone / douyin-phone-tall / douyin-pc / full，等待页面 `data-preset` 生效后量测：
   - 缩放：douyin-phone 1、douyin-phone-tall 0.8165（890/1090）、douyin-pc 1、full 1，均等于 `min(1, safeW/992, safeH/1090)`；
   - 安全区内：brandrow / h1 / sub / panel / q / a / bar 全部包围盒在安全矩形内（容差 0.75px），实测三块 maxOverflow=0；
   - 同一页面内切四次预设 `window.__noReloadMarker` 仍为 1（未 reload，OBS 浏览器源不断开）。
   测试在无 Chrome/Playwright 的机器上退化为档案数学校验（画布装进安全区），测试仍可绿。

## 验收

- `node --test live-stage/test/safety-zone.test.mjs` 2/2 绿（约 7s，其中真 Chrome 几何约 5s），整套 `node --test live-stage/test/` 28/28 绿。

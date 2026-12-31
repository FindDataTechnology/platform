---
stories: [S-live-video-library]
---

# live-stage-video-library — 语料一行 demo 即可全屏放片、播完自动回字幕舞台

## Stories

- `S-live-video-library` — 片库中有片源且语料条目引用时，命中先播开场白，再切全屏播放器放片，播完自动回字幕舞台；播放中的帧无 LIVE 顶栏与讲稿蒙版常驻（开场 3 秒除外），字幕仅在说话时出现

## 为什么

`live-stage/content/recipes.json` 的 `video` 配方（`{kind:"video", id:"tide-v5", hold:120000}`）与
`content/corpora/live.v1.json` 的 `promo-video` / `demo-reel` / `product-tour` 已声明 `demo.kind=video`；
`server/brain.mjs` 在念白结束后才 `director video <id>`，`scripts/director.mjs` 切 `video` 场景并让
`VideoPlayer` 加载 `video.html`，`pages/video.html` 上报 `/api/player` → `out/video-state.json`，
`watchEnded` 收到 `ended=true` 后 `scheduleRevert(2500)` 收回字幕舞台。但这条故事没有测试绑定与 change 载体，
`links.changes` 为空；且「先念白后放片 / 播完回舞台」与「播放帧无常驻叠层」从未被机检。

## 做什么

1. **A1 语料引用 → 片库 → 播放 → 回舞台**：
   - 真语料 `answer("有宣传片吗")` 返回 `promo-video` 三段开场白 + `intent=video:tide-v5`；`recipes.video` 与 `live.v1.json` 条目引用 `tide-v5`。
   - 临时运行态根放真 mp4 片源与 `videos/videos.json`；真起 `server.mjs`，`/videos.json`、`/videos/tide-v5.mp4`（200、`video/mp4`、`ftyp` 头、字节数一致）、`/video.html` 200，`POST /api/player` 落 `out/video-state.json`。
   - 真起 `brain.mjs`（带 TTS 缓存预置，避免联网合成；PATH 里的假 node 只拦 `director.mjs` 以替代 Windows OBS 舞台机）：弹幕「有宣传片吗」命中后先念白（`CACHE HIT`），才 `director video tide-v5`，此前不切空场景；写入 `video-state.json ended=true` 后 2.5s 收片调 `director stage`，调用序列严格 `[video tide-v5, stage]`。
   - 本机另做真 Chrome(159) 端到端实测：3s 蓝底 mp4 + headless Chrome 自然播完，`video-state.json` 自然上报 `{t:3,d:3,paused:true,ended:true}`，brain 在页面打开约 5.8s 后调 `director stage`，片尾态 `ended-mode=true`、`mini=false`、顶栏复原 `LIVE · 放映结束`。
2. **A2 播放帧无叠层**：`video.html` 默认 `data-fit=cover`，初始 `.cap.hide`、`.shade-bot opacity:0`；开播 `armMini()` 3s 后加 `body.mini`，CSS 隐藏 `.top` 与 `.shade-top`；字幕只由 `/state` 的 `speaking` 驱动（`setCap(j.a, !!j.speaking)`），说完 `hide` + 移除 `has-cap`；片尾 `showEnd()` 恢复顶栏并收字幕。
   - 本机真 Chrome(159) 1080×1920 实测 8s mp4：t=1.16s `topOpacity=1`（开场 3 秒内可见）、`capOpacity=0`；t=4.85s `mini=true`、`topOpacity=0`、`shadeTop=0`、`capHide=true`、`shadeBot=0`；写入 `state.speaking=true` 后 t=6.21s `capOpacity=1`、`hasCap=true`、`shadeBot≈0.994`；`speaking=false` 后 t=7.58s `capOpacity=0`、`capHide=true`、`shadeBot≈0.006`。

## 验收

- `node --test live-stage/test/video-library.test.mjs` 2/2 绿（约 7s），整套 `node --test live-stage/test/` 26/26 绿。
- `live-stage/videos/` 为运行态片库不入仓（repo hygiene 排除），测试与 smoke 均用临时 `LIVE_STAGE_ROOT` + ffmpeg 真 mp4。

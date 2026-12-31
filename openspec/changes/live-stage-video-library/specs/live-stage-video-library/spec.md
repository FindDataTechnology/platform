# live-stage-video-library Specification

## Purpose

直播放片由语料声明驱动：条目 `demo.kind=video` 指向片库条目，命中后先播开场白再全屏播放，
播完由播放页 ended 上报触发自动回字幕舞台；播放帧不常驻顶栏/讲稿蒙版，字幕只在说话时出现。

## ADDED Requirements

### Requirement: 语料引用片库 → 先念白后放片 → 播完自动回舞台

`live-stage/server/brain.mjs` MUST 在命中带 `video:<id>` 意图的条目时先完成念白（`prepareAudio`/`playAudio`），
再调用 `director video <id>` 切全屏播放器；`pages/video.html` MUST 向 `POST /api/player` 上报状态，
`brain.mjs` MUST 在 `out/video-state.json` 出现 `ended=true` 后 `scheduleRevert(2500)` 调 `director stage` 回字幕舞台。

#### Scenario: A1 命中 promo-video 全流程

- **WHEN** 片库存在 `tide-v5` 且弹幕命中引用它的 `promo-video`
- **THEN** 先念白再 `director video tide-v5`，播放结束上报 ended 后 2.5s 调 `director stage`

### Requirement: 播放帧无顶栏/讲稿蒙版常驻，字幕只在说话时出现

`pages/video.html` 在 cover 模式 MUST 于开播 3 秒后进入 `mini` 态隐藏 `.top` 与 `.shade-top`；
`.cap` 默认隐藏且 MUST 只在 `/state` 的 `speaking=true` 时显示（同时出现底部 shade）；片尾 MUST 恢复顶栏并收字幕。

#### Scenario: A2 播放中抽帧与字幕跟随

- **WHEN** 播放中抽取帧；分别处于开场 3 秒内、3 秒后无说话、`speaking=true`、`speaking=false`
- **THEN** 3 秒后顶栏与顶部遮罩不可见，字幕仅在 `speaking=true` 时可见，片尾顶栏复原

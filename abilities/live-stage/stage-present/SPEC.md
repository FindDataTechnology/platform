# stage-present（在场呈现）— 能力说明 v1.0.0

## 它解决什么

一个「场合」（直播、会议、展台、录屏）里，**画面要摆给谁看、哪些地方会被别人家的 UI 盖住**，每个频道都不一样。
与其在每个页面里写死 `padding`，不如把这件事收成一份档案 + 一份运行时，页面只管用。

## 档案（profiles.json）

```
channels
  <channel>
    canvas   { w, h }              ← 这个频道的画布尺寸
    current  "<preset 名>"          ← 当前生效的预设
    profiles
      <preset>
        title / desc
        top / bottom / left / right ← 四边安全内缩（画布像素）
```

现有频道：

| channel | 画布 | 预设 |
| --- | --- | --- |
| `live` | 1080×1920 | `douyin-phone`（默认）/ `douyin-phone-tall` / `douyin-pc` / `full` |
| `meeting` | 1920×1080 | `meeting-share`（默认）/ `meeting-full` |

## 运行时（runtime.js）

```html
<script src="/ability/stage-present/runtime.js"></script>
<script>
  StagePresent.init({ channel: "meeting" });   // 或 "live"
</script>
```

- 每秒轮询档案；把当前预设写成 CSS 变量 `--safe-top/bottom/left/right`、`--canvas-w/h`，并打 `data-channel` / `data-layout`（html）、`data-preset`（body）。
- 页面用 `.safe { position:absolute; left:var(--safe-left) … }` 把重要内容约束进安全区。
- `.safe > .canvas`（`data-design-w/data-design-h`）会按安全区等比 `scale()`，保证预设变苛刻时整体缩小而不是被切一半。
- `[data-fit]` 的元素按固定高度逐 2px 缩字号兜底。
- 预设变化触发 `layoutchange` 事件（`detail` = 展平后的布局对象）。
- 地址带 `?safe=1` 画黄色安全区虚线框（校准用）。
- `window.LAYOUT` 是旧别名（直播页沿用）；`window.LAYOUT_SCALE()` 手动重算缩放。

## 消费方

| 消费方 | 频道 | 页面 |
| --- | --- | --- |
| 直播 pack | `live` | `stage.html`（看板）/ `cast.html`（实操演示）/ `video.html`（放片） |
| 会议 | `meeting` | `meeting.html`（16:9 共享窗看板，`meeting.mjs` 把它共享出去） |

## HTTP

- `GET /ability/stage-present/profiles.json` —— 全量档案
- `GET /layout.json?channel=meeting` —— 某频道当前预设（扁平，兼容旧脚本）
- `POST /api/layout {"channel":"meeting","preset":"meeting-full"}` 或带上 `top/bottom/left/right` 数字 —— 改档案并即时生效

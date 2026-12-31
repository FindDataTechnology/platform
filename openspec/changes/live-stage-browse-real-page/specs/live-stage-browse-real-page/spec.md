# live-stage-browse-real-page Specification

## Purpose

弹幕命中 browse 意图时，直播舞台能把真实浏览器里的栏目真的打开、滚动并实时上屏；打不开时如实退回字幕舞台说明原因。

## ADDED Requirements

### Requirement: browse 命中 → 先切 browser 场景再真打开栏目滚动上屏

`server/brain.mjs` MUST 在慢动作 `browse` 启动前先完成 `director scene browser`（`flushScene()`），MUST 以
`spawn("node", [DIRECTOR, "browse", arg])` 运行；`scripts/director.mjs` 的 `browse` 分支 MUST 先
`SetCurrentProgramScene browser` 再 `spawnSync("node", [BROWSE, arg || "home"])`。`scripts/browse.mjs` MUST 仅在
`goto` 返回非 4xx/5xx 且 body 非空、无 WAF 拦截文本时记 `goto` 成功并继续 scroll/shot；`server/caster.mjs` MUST
把实时帧写入 `out/cast.jpg` 与 `out/cast.json`，`pages/cast.html` MUST 轮询 `/cast.jpg` 上屏。

#### Scenario: A1 browse:showcase

- **WHEN** 弹幕命中 `browse:showcase`，脚本清单为临时 fixture（goto 长页 → wait → scroll 800 → wait → shot）
- **THEN** `browse.mjs` exit 0 且输出 goto/scroll/shot，截图产出，页面 `scrollY > 300`，`cast.json` url 含目标路径且 frames > 0，
  `/cast.jpg` 为真实 JPEG 帧、`/cast.html` 可打开

### Requirement: 打不开就非零退出并如实回字幕舞台

`scripts/browse.mjs` MUST 在 CDP 不可用时打印 `BROWSE FAIL` 并 exit 1；`goto` 3 次尝试仍失败时 MUST 区分
WAF（`BLOCKED` exit 3）与页面错误（`HTTP <code> ... PAGE_FAIL ...` exit 4），步骤抛错 MUST exit 4；MUST NOT 以 exit 0 伪装成功。
`scripts/director.mjs` 在 browse 非零退出时 MUST 切 `demo` 场景并打印 `fallback -> stage`，MUST NOT 回退 `web`。
`server/brain.mjs` 在 browse 进程非零退出/起不来时 MUST 清掉 revert 计时器、写入 `kind:"browse-fallback"` 的如实说明
（`speaking:false`、`obj`、`fallbackCode`）并立即 `director("stage")`，MUST NOT 等满 hold。

#### Scenario: A2 浏览器不可用 / 404

- **WHEN** CDP 端口关闭，或真实 Chrome 打开一个 404 页面，或 brain 的 browse 子进程以 exit 7 结束
- **THEN** browse 分别 exit 1 / exit 4（有 `HTTP 404 try1... PAGE_FAIL...http_404`）；brain 调用序列为
  `scene browser` → `browse showcase` → `stage`，state.json 为 `browse-fallback` 且字幕说明「真实页面这会儿没打开…不拿空白页当已经上屏」

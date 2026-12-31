---
stories: [S-live-browse-real-page]
---

# live-stage-browse-real-page — 弹幕要看去哪就真打开哪：真 Chrome 打开栏目滚动上屏，打不开就如实回字幕舞台

## Stories

- `S-live-browse-real-page` A1 — 弹幕命中 `browse:showcase` → OBS 先切 browser 场景，真 Chrome 打开站点栏目并滚动，caster 实时帧经 `/cast.html` 上屏
- `S-live-browse-real-page` A2 — 浏览器不可用 / 目标页打不开 → 明确非零退出（不把空白页伪装成功），brain 写如实说明并切回字幕舞台

## 为什么

现场 `browse.mjs` 打开页面失败时会继续往下执行（`page.goto` 的异常被吞、404 也算成功）、最终 `exit 0`；
`director.mjs` 只把 exit 3（WAF）回退到 web 首页，其余失败仍停在 `browser` 场景的空白/错误页；`brain.mjs` 对非零退出
不写任何说明也不立即回舞台（等满 hold）。此外 `brain.mjs` 用 `setTimeout(0)` 推迟切场景，缓存命中时 await 不让出
事件循环，`browse` 进程先于 `scene browser` 启动，先后顺序不可靠。该故事此前无测试、无 change 载体（links.changes 空）。

## 做什么

1. **`scripts/browse.mjs` 真实成败判定**：支持 `LIVE_BROWSE_SCRIPTS` 环境变量覆盖脚本清单（供夹具/测试）；
   `goto` 每步最多 3 次尝试，检查 `resp.status() >= 400`、空 body、WAF 拦截文本（访问已被拦截 / Access Forbidden|Denied），
   成功才记 `goto <url>`；3 次都失败时 WAF → 打印 `BROWSE <name> :: ... BLOCKED <url>` exit 3，
   其他（404/空页/导航错误）→ 打印 `BROWSE <name> :: ... HTTP <code> try1... PAGE_FAIL <url> (<reason>)` exit 4；
   步骤抛错置 `hadErr`，收尾打印 `BROWSE PARTIAL ...` exit 4；CDP 连接失败仍是 `BROWSE FAIL <name> :: ...` exit 1。
2. **`scripts/director.mjs` browse 分支**：先 `SetCurrentProgramScene browser`、再 `spawnSync("node",[BROWSE,arg||"home"])`；
   只要 `r.status !== 0` 一律 `SetCurrentProgramScene demo` 并打印 `fallback -> stage (browse <arg> exit=<code>)`，
   不再回退 web 首页冒充已上屏。
3. **`server/brain.mjs` 失败兜底与先后顺序**：新增 `announceBrowseFailure(arg, code)` 把当前问题与如实说明
   「真实页面这会儿没打开，可能是浏览器不可用或页面打不开。我先回到字幕舞台，不拿空白页当已经上屏。」写入 state
   （`kind:"browse-fallback"`, `obj:arg`, `fallbackCode:code`, `speaking:false`）并打印
   `[stage] browse failed <arg> exit=<code> -> fallback stage: ...`；browse 子进程 `exit` 非 0（及 `error`）时清
   revertTimer、写如实说明、立即 `director("stage")`，不等 hold；新增 `pendingScene`/`flushScene()`，`slowAction()` 入口先
   把待切场景同步切完（`director("scene", scene)`），保证 `scene browser` 先于 `browse showcase` 启动。
4. **测试 `live-stage/test/browse-real-page.test.mjs`**（2 tests，真跑优先）：
   - A1：真语料 `answer("看板数据长什么样")` → intent `browse:showcase`；真 `scripts.json` showcase
     含 `/showcase/` goto 与 scroll；源码断言 brain/director/cast.html 契约；临时 HTTP fixture 长页 + 临时 `LIVE_BROWSE_SCRIPTS`
     `fixture`（goto `/long` → wait 300 → scroll 800 → wait 400 → shot `browse-fixture.png`）；真 headless Chrome(159) CDP +
     真 `caster.mjs` + 真 `server.mjs`（临时根/端口）→ 等首帧 cast.jpg → 真跑 `browse.mjs fixture` exit 0、stdout 含
     `goto .../long`、`scroll 800`、`shot browse-fixture.png`，`out/browse-fixture.png` > 2000B；Playwright connectOverCDP 读页面
     `location.href` `/long`、`scrollY > 300`、`body.scrollHeight > scrollY`；`out/cast.json` `url` 含 `/long` 且 `frames > 0`；
     caster stdout `connected; page=` / `screencast started`；HTTP `/cast.html` 200 且含 `LIVE · AI 正在操作浏览器`、`/cast.jpg` 200
     `image/jpeg` 且 JPEG 魔数 FF D8 > 1000B、`/cast.json` url `/long` frames > 0。
   - A2：CDP 端口关着跑 `browse.mjs bad` → exit 1 匹配 `BROWSE FAIL bad ::`；真 Chrome 跑 404 页 `missing` → 3 次尝试后 exit 4
     stdout 匹配 `HTTP 404 try1 ... PAGE_FAIL ... http_404`；源码断言 director browse 分支 `if (r.status !== 0)` → demo 场景且
     无 `sceneName: "web"`；真起 brain.mjs（预置 TTS 缓存、PATH 假 node 只拦 `director.mjs`：参数含 ` browse ` 则 exit 7，
     其余 exit 0）弹幕触发后断言调用序列严格 `scene browser` → `browse showcase` → `stage`、stdout 含
     `[stage] browse failed showcase exit=7 -> fallback stage`、`state.json` `kind=browse-fallback`、`speaking=false`、
     `a` 匹配「真实页面这会儿没打开」「不拿空白页当已经上屏」、`q.text`、`obj=showcase`、`fallbackCode=7`。

## 验收

- `node --test live-stage/test/browse-real-page.test.mjs` 2/2 绿（约 14s，含真 Chrome 打开 fixture 页与 404 页）；
  整套 `node --test live-stage/test/` 30/30 绿（约 13s）。

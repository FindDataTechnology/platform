# tasks — live-stage-repo-and-corpus

- [x] 1. 收源：把 116 个源文件按 `server/ pages/ ability/ content/ scripts/ ops/` 分层落进 `live-stage/`；排除 `node_modules/`、`videos/`、运行态文件（`hall-sessions.json`、`hall-leads.jsonl`、`*.bak`、探针产物）
- [x] 2. 脱敏：仓内不留内网 IP 字面值；`hall.mjs` 默认 base 改为「无配置即报错退出」；`intro.mjs` 的 `D:/live-stage/` 默认路径改为相对仓根
- [x] 3. 语料版本化行为锁死：`content/active.json` 指向不存在版本时启动非零退出并列出可用版本（有则补测试，无则实现）
- [x] 4. 三段式 lint 可跑且入 CI：`node live-stage/scripts/lint.mjs live`；新增一条缺 cta 的负例夹具证明它会红
- [x] 5. 启动文档 `live-stage/README.md`：四个面各自的启动步骤与外部依赖清单
- [x] 6. 单测：`live-stage/test/` 覆盖 active.json 版本解析、hall base 缺失时退出、lint 正负例
- [x] 7. 验收脚本 `acceptance/live-stage-repo-and-corpus.mjs`：仓内无内网 IP、lint 正负例、坏版本名非零退出、hall 无配置非零退出
- [x] 8. env-gated：在新机器按 README 起四个面（缺 OBS/Chrome 时标 BLOCKED 并写明缺什么）
  - 2027-01-01 本机（macOS，无 D:/live-stage，Chrome 159 CDP 9222 在，OBS/TTS/知库端点不在）逐面按 README 实测：
    - 入场页 `hall.mjs` ✅ `HALL_BASE=http://127.0.0.1:18790 HALL_PORT=18790 LIVE_STAGE_ROOT=/tmp/ls-hall-smoke node live-stage/server/hall.mjs` → 监听 18790；`/api/stats` 200 `{"count":0,"leads":0}`、`/join` 200 5830B、`/qr.png` 200 5602B、`POST /api/identity` 200 返回方案 JSON、`POST /api/chat` 200 走待补兜底
    - 舞台页 `server.mjs` ✅ `STAGE_PORT=18787 LIVE_STAGE_ROOT=/tmp/ls-stage-smoke2 node live-stage/server/server.mjs` → `/stage.html` 200 7803B、`/video.html` 200 10291B、`/cast.html` 200 4722B、`/layout.json` 200 748B、`/videos.json` 200
    - 浏览器场景 `caster.mjs` ✅ `LIVE_STAGE_ROOT=/tmp/ls-caster-smoke node live-stage/server/caster.mjs` → `connected; page=about:blank` / `screencast started`，`out/cast.jpg` 3853B、`out/cast.json` `{"frames":1}`
    - 片库 ✅ 页面由 `server.mjs` 提供（`/video.html` 200）；`videos/` 不入仓（本机为空）→ 无片可放属预期，片源放 `<LIVE_STAGE_ROOT>/videos/`
    - BLOCKED（按约定写明缺什么）：上屏 `BLOCKED: 缺 OBS`（本机无 OBS 浏览器源）；配音 `BLOCKED: 缺 TTS`（`msedge-tts` 不在 node_modules）；知库 `BLOCKED: 缺知库端点`（未设 `KNOWLEDGE_ENABLED` / `KNOWLEDGE_MCP_URL`）

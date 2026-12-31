---
stories: [S-live-reproducible-in-repo, S-live-corpus-versioned, S-live-three-part-answer]
---

# live-stage-repo-and-corpus — 直播舞台进仓 + 语料版本化与三段式机检

## Stories

- `S-live-reproducible-in-repo` — 舞台代码进仓、按文档能在另一台机器跑起来（本 change 的主故事）
- `S-live-corpus-versioned` — 语料按版本存档，active.json 指向当前版本，坏版本名必须报错不静默回落
- `S-live-three-part-answer` — 每条讲解 hook/body/cta 齐全，缺段被 lint 拦

## 为什么

直播舞台已经在真直播间跑了（弹幕讲解、浏览器上屏、放片、扫码入场、安全区），但它
只活在一台 Windows 机器的磁盘上、没有仓库：116 个源文件（约 0.32 MB）在
`D:\live-stage\`，Mac 侧只是工作副本。后果是**没有任何一条能力可以被机检验收**——
改一行只能在直播中断里试，能力无法被评审、无法被 CI 覆盖，换个环境就装不起来。

`product-blueprints/live-stage.yaml` 的 `S-live-reproducible-in-repo` A2 明写「代码尚未进仓
时机检必须判红——无仓即无 gate」。本 change 就是把这条红变绿的第一步：把源收进仓，
并把语料版本化与三段式检查这两个最容易退回人工的判断做成机检。

## 做什么

1. **收源进仓**：把直播舞台的源文件（服务端脚本、页面、语料、能力包、启动脚本）
   落到本仓 `live-stage/` 下，按职责分层：`server/`（server/brain/caster/hall/intro/tts）、
   `pages/`（stage/cast/video/meeting）、`ability/stage-present/`、`content/`（corpora + active.json +
   recipes）、`scripts/`（director/setup-*）、`ops/`（启动脚本）。
   **不入仓**：`node_modules/`、`videos/`（片源体积）、任何本机运行态文件
   （`hall-sessions.json`、`hall-leads.jsonl`、`*.bak`、探针产物）。
2. **去掉硬编码内网地址**：`hall.mjs` 的默认 base 回落改为「必须显式配置」——
   读 `HALL_BASE` 环境变量或仓内 `hall-config.json`（gitignore），都没有时**报错退出**
   而不是回落到某个内网 IP。`intro.mjs` 的 `D:/live-stage/...` 默认路径同样改为
   相对仓根的默认值。
3. **语料版本化的真实行为**：`content/active.json` 指向不存在的版本名时，启动必须
   报错并列出可用版本（现在的情况需要实测确认，若已报错则补一条测试把它锁住）。
4. **三段式 lint 进 CI**：把 `lint.mjs` 改成可在仓根跑（`node live-stage/scripts/lint.mjs live`），
   退出码非零即失败，并接入一条 CI 步骤。
5. **启动文档**：`live-stage/README.md` 写清从零到能看到四个面的步骤（舞台页 / 浏览器场景 /
   片库 / 入场页），以及每个面各需要哪些外部依赖（OBS、Chrome CDP、TTS、知库端点）。

## 不做什么

- 不改直播的直播行为（语料内容、讲解逻辑、场景切换规则保持现状）——本 change 只做「进仓 + 可机检」。
- 不解决扫码入场的公网可达（那条归 `cross-machine-expose` task 15 的 P0 收口，
  本 change 只把 hall 的内网回落去掉，不让它假装可用）。
- 不接真知库（`S-live-real-kb` 另立 change）。
- 不动 `videos/` 片库的存储方案。
- 不在本 change 里改 OBS 场景或安全区预设的取值。

## 验收

- `node live-stage/scripts/lint.mjs live` 退出码 0，且喂一条缺 cta 的语料时退出码非零。
- 把 `active.json` 指向不存在的版本时，启动脚本非零退出并打印可用版本列表。
- `HALL_BASE` 与 `hall-config.json` 都不存在时，`hall.mjs` 非零退出且不监听端口。
- 仓内不再出现内网 IP 字面值（公开快照扫描 + 仓内 grep 双判）。
- 在一台没有预装的新机器上按 `live-stage/README.md` 能起四个面（env-gated：需 OBS/Chrome，标 BLOCKED 并写明缺什么）。

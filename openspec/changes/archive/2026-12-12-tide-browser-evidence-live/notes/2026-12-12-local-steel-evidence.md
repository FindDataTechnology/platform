# 本地 Steel 实证（协调岗事实输入，12-12）

## 结论

用户要求「云端和本地的 steel 浏览器都试下」——**两面齐了**：
- 云端：cheap 集群 steel（10.43.132.107:3000），证据链五环全通电（截图+MP4+manifest+gate+看板）。
- 本地：Mac 无 Docker，但 Steel 官方支持 Node.js 直跑（`npm install && npm run dev` 路线）。
  实测走通：clone → 删 husky prepare → `npm install -w api` → `npm run build -w api` →
  `cd api && PORT=3300 node build/index.js`，用系统 Chrome 渲染。
  真跑：platform 首页 1280×713 JPEG（238KB），证据落
  `evidence/owner@local/tide-steel-local-mxk0uoha/`。

## 机制缺口（供提案岗取舍）

facet 的 steel provider（`facet/browser-domain/providers/steel.js`）只实现云端的
`POST /v1/sessions/:id/commands` 面。本地 Steel 暴露的是 quick-action 面
（`POST /v1/scrape`、`POST /v1/screenshot`，body `{url, delay?, fullPage?}`），没有 commands
路由（实测 404）。所以 broker 若指向本地 Steel：health 过、acquire 过、run 全 unknown——
机器可跑但判据面判不了。

候选（按 provider 能力降级契约，同 cdp-cloud lease-only 的先例）：
- A. provider 探测 commands 面不可用后降级到 quick-action 面：把 steps 折叠成
  scrape/screenshot 序列，assertText 用 scrape 的 HTML/text 判——能力减配如实标注
  （`capabilities.asserts: "html-only"`）。
- B. 明确不支持，provider.health() 对本地实例返回 `{ok, execution:false}`，让选面方
  一眼看出这台只能当 lease 用。

## 另注：delay 是本地 screenshot 的必填纪律

`/v1/screenshot` 不带 `delay` 会截到 SPA 的 Loading 屏（白屏 7.4KB）；`delay: 5000` 后完整
落版（238KB）。与 assertText 有界轮询同一类渲染竞态，判据侧要有等价防护。

## 判据建议

真跑本地 Steel（上述启动命令）+ `POST /v1/screenshot {url, delay:5000}` → JPEG > 50KB 且
可人工目击版式；负例：delay=0 的截图应与正例在尺寸上有可区分差异（本实测 7.4KB vs 238KB）。

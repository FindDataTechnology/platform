## 1. 路线图页（`site-zhiyu/roadmap.html` + CSS 增量）

- [x] 1.1 页首声明块：「以下为方向，非在产」+ 一句它为什么单独成页（首页只讲在产的面）。
- [x] 1.2 方向卡一 · 视频会议接入（`data-direction="remote-meeting"`）：
      方向是什么（智能体以参会者身份入会、录制、转写进房、团队作答回写会议）；
      为什么是它（今天的会议只是"每人自己录一段"，机器人入会才是"团队真的在会里"）；
      今天到哪一步（诚实写：会议的采集/转写/入房已在产，机器人入会尚未立项）；
      缺什么才能说已上线（逐个平台的开放能力真机核实 + 录制合规声明）。
      状态：`data-status="direction"`。
- [x] 1.3 方向卡二 · 社交与 IM 会话（`data-direction="social-im"`）：
      方向是什么（团队号经 Slack 等群挂载，群里每个人是一座匿名席）；
      为什么是它（群是中国人谈事的地方，今天只在四个平台）；
      今天到哪一步（企业微信端到端已跑通；飞书/Telegram/公众号同径待验收；Slack 尚未实现）；
      缺什么才能说已上线（Slack adapter + 群桥真机验收 + 团队号落地）。
      状态：`in-flight`（`data-work="add-zhiyu-team-account"`——团队级入口已立项）。
- [x] 1.4 页内不出现任何交付日期；不做时间轴视觉。
- [x] 1.5 视觉：复用首页 token（ground/surface/hairline/ink/ember/cyan/teal/mono），
      不引第二套字体或图标语言；`prefers-reduced-motion` 下无动效。

## 2. 首页与页脚（各一行）

- [x] 2.1 顶栏加一个 `路线图` 链接指向 `roadmap.html`。
- [x] 2.2 页脚加一个同链接。
- [x] 2.3 首页正文、六章、守则句、活演示令牌**一字不动**。

## 3. 判据（`scripts/test-zhiyu-site.mjs`，`node --test`）

- [x] 3.1 首页含守则句「以上全部在产。不是路线图。」
- [x] 3.2 首页全文不含禁词：视频会议、Slack、Zoom、腾讯会议、飞书会议、钉钉、Discord。
- [x] 3.3 `roadmap.html` 存在且含"非在产"声明。
- [x] 3.4 状态标记白名单：页内所有 `data-status` 取值 ∈ {shipped, in-flight, direction}。
- [x] 3.5 `在产` 条目的锚点确实存在于首页；`在途` 条目的 `data-work` 立项目录确实存在。
- [x] 3.6 页内无日期形态（`20\d\d`、`Q[1-4]`、`本月`、`下周` 等）出现在方向卡内。
- [x] 3.7 测试可判红：故意在首页插一个禁词，断言失败并点名该词（负向自检用例）。
- [x] 3.8 内部过程词禁入：openspec / change / spec / ticket / 分支名 / 仓库 / NodePort / cheap-N。

## 4. CI 与文档

- [x] 4.1 测试自动纳入既有单元测试 lane（`scripts/test-*.mjs` 由 `scripts/unit-shard.mjs` 收录，
      已用 `node scripts/unit-shard.mjs --list` 核实本文件在列）。
- [x] 4.2 `docs/zhiyu-site-design.md` 补一节：路线图页的存在、三种状态标记、与首页的边界。

## 5. 部署

- [ ] 5.1 拷 `roadmap.html` 与更新后的 `index.html` / `style.css` 到 `/srv/zhiyu-site/`。
- [ ] 5.2 Caddy 块加 `roadmap.html` 的 `Cache-Control "no-cache"`（与 `index.html` 同策略）。
- [ ] 5.3 公网验证：`curl -s https://zhiyu.finddatatech.cloud/roadmap.html` 可见"非在产"声明；
      首页仍可见守则句且顶栏有路线图入口。

## 归档豁免

归档豁免：2026-11-21 5.1/5.2/5.3 已由线上实测兑现——curl -sI https://zhiyu.finddatatech.cloud/roadmap.html 返回 200 + Cache-Control: no-cache，页面 data-direction/data-status 计数与 site-zhiyu/roadmap.html 逐项相同，正文含「非在产」；仅未回勾

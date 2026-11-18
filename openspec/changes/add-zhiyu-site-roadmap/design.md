## Context

见 proposal「Why」。设计只需要知道：

- 站点是**三文件纯静态**（`index.html` / `style.css` / `script.js`），无构建、无路由、无依赖；
  部署是雷池机本地目录 + Caddy `file_server`（`docs/zhiyu-site-deploy-requirements.md` §二）。
- 首页的六章**全部在 `.orbit` 内**，活桌贯穿到页脚之前；这是一条已被设计文档钉死的硬约束
  （`docs/zhiyu-site-design.md`「Never」：不让任何章节落到 orbit 之外）。**往首页加章节会撞它。**
- 站点已被 `biome.json` 覆盖（`"includes": ["site-zhiyu/**"]`），但没有行为级测试。
- `site-plaza` 已有站点测试先例：`scripts/test-plaza-site.mjs`（`node --test`，四类断言）。

## Goals / Non-Goals

Goals：给未上线的方向一个诚实位置；把"首页不预热"从文档纪律变成可判红的测试；首页零改动。

Non-Goals：不改首页六章；不做多语言（站点本就是 zh-CN 领头、无 locale 文件）；不做 CMS；
不把 roadmap 做成产品页或登录入口（那是另一个话题，待团队号落地后再议）。

## Decisions

### D1 · 独立页文件，不做首页第七章

往首页加章节会撞「六章全在 orbit 内、活桌贯穿到页脚」这条硬约束，也会稀释首屏的单一论点
（一张桌讲一件事）。独立页是**零风险**的：不影响首页任何一条既有纪律。

代价是站点从三文件变四文件（+ CSS 增量）。接受——`file_server` 按路径取文件，无需改配置。

### D2 · 状态标记映射到"能核到的东西"，而不是自评置信度

三种取值各自绑定一个**客观可核对对象**：

| 标记 | 判据 |
|---|---|
| `在产` | 首页有对应章节（可点击到 `#space` 等锚点） |
| `在途` | 元素的 `data-work` 指名的立项确实存在于仓内 `openspec/changes/` |
| `方向` | 明确写"尚未立项" |

否决「高/中/低优先级」或「近期/远期」：那些是自评，无法核对，正是"即将上线"的变体。

**`在途` 的依据只在测试里核，不印在页上**：访客不该为了信一个标签去读我们的过程词汇
（change / OpenSpec / spec）。页面只写「已立项，尚未上线」，测试在仓内验证那个立项真实存在。
这条也堵住了"标签是空的"——没有立项就写不出 `data-work`，测试立刻红。

### D3 · 判据落在 HTML 的结构属性上，不解析自然语言

状态标记以 `data-status="shipped|in-flight|direction"` 落在元素上，测试只读这个属性。
理由：正文措辞会改，结构属性不会；且这让"非法第四种取值"变成一次属性白名单检查。

同理，每条方向的标题带 `data-direction="remote-meeting|social-im"`，让"两条方向都在"可断言。

### D4 · 首页禁词表放在测试里，不放在文档里

禁止词表（视频会议/Slack/Zoom/…）写进 `scripts/test-zhiyu-site.mjs` 的常量。
理由：写进文档会 rot；写进测试则每次 CI 都会执行。词表要加就改测试——那是一次显式的、留下
review 痕迹的动作。

### D5 · 不加日期，连"路线图"的时间轴隐喻都不用

页面**不做时间轴视觉**（Gantt / 季度列 / Now-Next-Later 的时间轴），只做"方向卡片"。
理由：时间轴会诱导读者读出交付承诺，而这页承诺不了。

## Risks / Trade-offs

- [路线图页变成第二个首页，维护两份世界观] → 页首一句 + 每张卡都回指首页章节（`在产` 条目）
  或 change 名（`在途` 条目），让它是"首页的注脚"而不是"第二个门面"。
- [禁词表太严，正常文案被误伤] → 禁词表只收**能力名**（视频会议/Slack/…），不收通用词
  （"会议""群聊"在首页本来就该出现，讲的是已上线的房间/群桥）。测试只查禁词表内的字符串。
- [smoke：静态站没有运行时，测试只能查文件] → 这就是全部需要的：纪律是文案纪律，判据就是文案。

## Migration Plan

1. 新增 `roadmap.html` + CSS 增量，先本地开 `python3 -m http.server` 肉眼看一遍。
2. 新增 `scripts/test-zhiyu-site.mjs`，跑绿。
3. 接入 CI（在既有站点/构建步骤里加一行 `node --test scripts/test-zhiyu-site.mjs`）。
4. 部署：拷三个文件 → 四个文件到 `/srv/zhiyu-site/`；Caddy 块加 `roadmap.html` 的 `no-cache`。
5. 回滚：删 `roadmap.html` 并从首页摘掉两个链接即可（首页改动只有两行）。

## Open Questions

- 首页顶栏那个「开一间房」CTA 指向万星。团队号落地后它应否改为"进团队号"的入口，
  属团队号那条 change 的收口范围，不在本 change 决定。

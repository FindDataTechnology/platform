## 1. 先堵洞：Slack 声明 + 能力测试派生（独立可发）

- [x] 1.1 `server/bots/slack.js` 的 `registry` 加 `outbound: { mode: "url-keyed" }`，并在文件头注释说明凭据走 `Authorization: Bearer`、无调用方 IP 白名单。验证：`node -e 'import("./server/bots/adapter.js").then(m=>console.log(m.outboundCapabilityFor("slack")))'` 输出 `{"mode":"url-keyed","inbound":true}`。
- [x] 1.2 `scripts/test-bot-outbound-capabilities.mjs` 的平台清单改为从 `BOT_TYPES` 派生，断言「除 `isOutboundOnly` 的类型外，每个类型的 `mode !== "none"`」。验证：删掉 1.1 的那行后该测试变红并点名 `slack`；恢复后变绿。
- [x] 1.3 同测试补一条反向断言：`isOutboundOnly` 的类型其 `capability.inbound === false`，且 `slack` 不在该集合里（防再次出现「声明说不收、路由照样注册」的矛盾）。验证：把 `slack` 临时改成 `inbound:false` 后测试红。
- [x] 1.4 跑一次真实解析，确认其余六个平台的能力表未受影响。验证：七行输出与改动前逐个对照，仅 `slack` 一行变化。

## 2. 适配器实现（协议层，先能跑单测）

- [x] 2.1 新增 `server/bots/mattermost.js`，导出 `registry`：`outbound: { mode:"url-keyed", inbound:true }`、`credentialFields`（`siteUrl` 必填非密、`botToken` 必填加密、`webhookToken` 可选加密）、`qr: { strategy:"manual", field:"siteUrl", hintKey:"botsPage.qr.hint.manual" }`。验证：`node server/bots/mattermost.js` 跑文件尾的自检，输出 OK。
- [x] 2.2 实现 `parseMessage`：输入 outgoing webhook 的 JSON，返回 `{ chatKey, senderName, text, platformMessageId }`；`chatKey` 在线程内时是 `<channel_id>:<post_id>`，否则 `<channel_id>`；bot 自己发出的消息（`user_id` 等于 bot 自身）与编辑事件返回 `null`。验证：自检覆盖三种输入（普通消息 / 线程回复 / bot 回声），第三种返回 null。
- [x] 2.3 实现 `verifyWebhook`：比对 payload 里的 `token` 与凭据中的 `webhookToken`（常量时间比较）；不匹配即抛错。验证：自检断言错误 token 抛错、缺失 token 抛错、正确 token 通过。
- [x] 2.4 实现 `sendText(cred, chatKey, text)`：`POST {siteUrl}/api/v4/posts`，header 带 `Authorization: Bearer <botToken>`，body `{channel_id, message, root_id?}`；`chatKey` 含 `:` 时后半段作 `root_id`。验证：自检用注入的 fetch 断言请求 URL、header、body 三件都对；并断言 `chatKey` 分裂结果（`"C1:123"` → channel `C1`, root `123`）。
- [x] 2.5 实现 `start(bot, deliver)`（websocket 入站）：连 `{siteUrl}/api/v4/websocket`，认证后订阅 `posted` 事件，过滤非本 bot 加入频道的消息与回声，转成 canonical 消息交给 `deliver`；返回一个 `stop()`。验证：自检用本地起的假 ws 服务断言（a）收到 posted 事件后 deliver 被调用一次、（b）回声不调用、（c）`stop()` 后连接关闭且不再投递。
- [x] 2.6 导出 `defaults`（出厂文案/超时/分流），并在注释里写明「本模块不消费它，由配置层合并」（对齐 `externalize-im-platform-adapters` 的 D4）。验证：`grep defaults server/bots/mattermost.js` 有导出，且全仓没有任何地方读它（`grep -r "\.defaults" server/ gateway/` 无命中）。

## 3. 接线（注册、形态选择、前端）

- [x] 3.1 `server/bots/adapter.js`：`BOT_TYPES` 加 `"mattermost"`，`adapters()` 加一行映射。验证：`BOT_TYPES.length === 8`；`outboundCapabilityFor("mattermost")` 返回 url-keyed/inbound true。
- [x] 3.2 形态选择：确认 `server/bots.js:385` 的 `adapter.start && !publicBaseUrl()` 分支对 mattermost 生效，且 `publicBaseUrl()` 非空时不调 `start`（改走 webhook 路由）。验证：单测模拟两种 env，断言 `start` 只在无 `PUBLIC_BASE_URL` 时被调用一次。
- [x] 3.3 `web/src/components/bots/BotPlatformIcons.tsx` 加 Mattermost 图标并在映射表注册；五语 `common.json` 加 `botsPage.types.mattermost`。验证：`npm run check:locales` 通过；biot 页面平台格子里出现第八个。
- [x] 3.4 凭据表单：`webhookToken` 标注为「仅在用回调入站时需要」（因为 websocket 模式下用不到）。验证：表单渲染该提示文案；只填 siteUrl+botToken 保存成功。

## 4. 管线测试（走真实路由，不只测适配器）

- [x] 4.1 新增 `scripts/test-mattermost-bot-pipeline.mjs`：走 `/api/bots/webhook/:botId/:secret` 真实路由，覆盖（a）正确 token 产生一个回合、（b）错误 token 403 且不记录正文、（c）bot 回声不产生回合、（d）线程键 `<channel>:<post_id>` 落到同一会话、（e）非线程消息落到频道会话。验证：`node --test scripts/test-mattermost-bot-pipeline.mjs` 全绿。
- [x] 4.2 超时纪律测试：断言收到 webhook 后响应在毫秒级返回（不等回合），且回合结束后有一次 `POST /api/v4/posts`。验证：用桩进程断言响应时间 < 1s 且 posts 请求发生在其后。
- [x] 4.3 重复处理防护：断言同一 `platformMessageId` 的第二次投递不产生第二个回合（走既有幂等层）。验证：同 payload 连发两次，回合计数为 1。
- [x] 4.4 可见面测试：断言未加入频道的 `posted` 事件被丢弃，不产生回合。验证：构造一个 `channel_id` 不在该 bot 名单里的事件，回合计数为 0。

## 5. 收口

- [ ] 5.1 全量单测：`npm run test:unit`。验证：输出全绿（含新增四个测试文件）。

  **状态（2026-11-19）：未勾，等待 GitHub Actions 出结论。** 本机跑过一次并在 2217 pass / 12 fail 处中断，
  但按用户明令（记忆 `no-local-testing-use-github-ci`：本机跑绿不构成证据）**本机结果不作数**。
  已核实的事实留档：那 12 条失败分布在 8 个文件（`test-agent-spec-sheet` ×2、`test-app-zhiyu-routes`、
  `test-archive-db-path`、`test-connector-report-render` ×4、`test-context-pressure-face`、
  `test-cron-interrupted-beat-boot-order`、`test-cron-interruption-turn-event`、`test-delegation-depth-hop`），
  **8 个文件无一 import `bots/` / `BOT_TYPES` / `adapter.js`，且全部未在本 change 中被修改**；
  其中前 3 个做过 stash 基线对照（stash 掉本 change 全部改动后单跑，同样红）⇒ 与本次改动无关的既有红。
  本 change 的两个新测试（`test-bot-outbound-capabilities` 6 条、`test-mattermost-bot-pipeline` 9 条）
  已确认在 `scripts/unit-shard.mjs --list` 的 815 个文件清单里，会被 CI 跑到。
- [ ] 5.2 静态与构建：`npm run lint`、`npm run check:locales`、`npm run web:build`。验证：三条命令都成功。

  **状态（2026-11-19）：未勾，同 5.1 的理由（本地结果不作数）。** 已本地跑过的三条命令结果供参考：
  `biome check` 改动 6 个文件全绿、`check:locales` 五语全 OK（3832 keys）、`web:build` 7.34s 成功。
  以 CI 的 lint / build 步骤为准。
- [x] 5.3 在 `openspec/changes/externalize-im-platform-adapters/tasks.md` 的 1.1 附近补一句「mattermost 的 defaults 已就位待合并」。验证：该 change 的 tasks 里能搜到 mattermost。
- [x] 5.4 更新 `paas/docs/registry-maintenance.md` 的运行表，登记第八个 bot 类型与它的两种入站形态。验证：文档里能查到该类型，且写明形态判据。

## Workflow follow-up

- 真机端到端验收待自托管实例可用后由运营者完成（根 change `add-mattermost-infrastructure` 的 3.4 产出 webhook URL 之后）。上产检查单必须点名「单测绿灯 ≠ Mattermost 已跑通」。
- 归档前把 `social-bot-channels` 的 delta 同步进主 spec。

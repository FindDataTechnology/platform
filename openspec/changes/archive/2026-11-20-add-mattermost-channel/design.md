## Context

见 `proposal.md` 的 Why。设计所需的事实都是实读的：

**适配器契约与今天的实况**

```
server/bots/adapter.js
  BOT_TYPES = [telegram, feishu, wecom, wechat-oa, wecom-bot, slack, wecom-webhook]   ← 7 个
  OUTBOUND_MODES = [url-keyed, proactive-ip-gated, passive-window, none]
  契约注释：「so adding a platform forces the author to state its outbound shape」
实测 outboundCapabilityFor("slack") → {mode:"none", inbound:false}      ← 假的
实测 isOutboundOnly("slack")        → false                              ← 与上一行矛盾
```

`scripts/test-bot-outbound-capabilities.mjs` 的平台清单是**字面量五元组**，不从 `BOT_TYPES` 派生，
所以 11-18 加 Slack 时没有任何闸响。

**两条现成的接缝**

```
server/bots.js:385   if (adapter.start && !publicBaseUrl()) { entry.stopPoll = adapter.start(bot, onMsg) }
                     ↑ 今天生产 PUBLIC_BASE_URL 未配置（platform.yaml 零命中），
                       所以这个分支对所有 bot 都开着；今天只有 telegram 用。
                     ↑ 返回一个 stop 函数，stop() 时调用 → websocket 的生命周期天然有位置。
lib ───────────────── postJson / fetchWithTimeout 已有统一超时纪律
```

**Mattermost 平台事实（官方文档实读）**

- `OutgoingIntegrationRequestsTimeout` 默认 **30 秒**，可配置，作用于 outgoing webhook /
  slash command / interactive message。「increase this value if you have external integrations
  that can take some time」——但房间回合是分钟级，把超时调到分钟级会让平台侧积压。
- outgoing webhook 的触发规则：channel 留空 + trigger words 留空 = 该团队所有公开频道所有消息；
  两者都填则取交集。**没有「只订阅指定频道」以外的精细选择**。
- outgoing webhook 的 payload 含 `token / channel_id / channel_name / user_id / user_name /
  post_id / text / trigger_word`，token 用于校验来源。
- 回复可带 `response_type: "comment"` 挂到触发消息的线程下（需要非超时）。
- bot 账号 + personal access token 是官方推荐给自动化用凭据的方式
  （「We recommend avoiding human/System Admin personal access tokens for automations」）。
- websocket：`wss://<site>/api/v4/websocket`，认证后订阅事件流（v4 API 已提供，稳定）。

## Goals / Non-Goals

Goals：
- 修掉 Slack 的假声明，并让这类漏声明**今后必然红**。
- 第八个 bot 类型，形态与既有七个同构（适配器契约不变、群桥零改造）。
- 入站两种形态（主动连接 / 回调）按部署条件可判定，且下游无感。

Non-Goals：
- 不做「配置驱动的平台接入」（那是 `externalize-im-platform-adapters`；本 change 的
  `defaults` 导出为它留位，但不消费它）。
- 不做 slash command / interactive message / Block Kit 富交互。
- 不做 OAuth 安装流。
- 不做多实例 / 多 workspace token 轮换。

## Decisions

### D1 · Slack 的声明是 `url-keyed`，不是 `proactive-ip-gated`

`chat.postMessage` 的凭据是 `Authorization: Bearer xoxb-…`，走请求头；Slack 不按调用方 IP
做白名单。所以它和 telegram / feishu 同一档。

**这不是「顺手补一个字段」**：它决定绑定面板说真话、决定 Slack bot 能否当出流腿。
上一轮实测的 400 错误（"that bot has no outbound path"）就是这条缺失的直接后果。

### D2 · 能力测试从 `BOT_TYPES` 派生，且断言「除纯出流腿外都不是 none」

```js
const KEYS = BOT_TYPES.filter((t) => !isOutboundOnly(t));
for (const t of KEYS) assert.notEqual(outboundCapabilityFor(t).mode, "none", `${t} 漏声明`);
```

**为什么这条比「把 slack 加进字面量表」重要**：字面量表是把「已知平台」写死第二遍，
下一个平台照样漏。派生 + 断言「不是 none」把漏声明从「静默变成不能发」变成一次红灯。

**替代方案（否决）**：在 `adapter.js` 的 `getAdapter` 里对未声明者抛异常。否决理由：
那会把一个数据缺失变成运行时崩溃，破坏「模块降级」的既有约定（`Bot module degrades
gracefully` 是既有需求）。

### D3 · 入站形态的选择判据 = 有没有 `publicBaseUrl()`

```
publicBaseUrl() === null  → adapter.start(websocket)     ← 生产现状
publicBaseUrl() !== null  → webhook 路由（outgoing webhook，token 校验）
```

这正好复用今天 telegram 已经在走的分支，不需要新的环境变量或新的开关。
**两者不能同时开**：同一消息两条路径各处理一次会产生重复回合。

代价：如果部署从「无公网」变成「有公网」，形态会切换，而既有 websocket 连接需要重连。
处置：形态判定放在 bot 的 `reload()` 里（今天是「每次配置变更都会重跑」），
切换时先停旧的后起新的——`entry.stopPoll` 已经提供了这个位点。

### D4 · 回调形态立刻 200，回答走 REST 发回

Mattermost 的 30 秒同步等待窗与分钟级回合不兼容。所以：

```
收到 outgoing webhook → 校验 token → 200 {"text": ""} 立即返回
                     → 异步跑回合 → POST /api/v4/posts 发回
```

**为什么不是在响应体里返回 `{"text":…}`**：那要求回合在 30 秒内跑完。把
`OutgoingIntegrationRequestsTimeout` 调到 5 分钟等于让平台侧为每个回合挂一个连接，
且平台是单线程处理 webhook 的（用户会看到其他集成一起变慢）。

**代价**：回答不再挂在触发消息的线程下（`response_type: "comment"` 需要同步响应）。
处置：如果 inbound 事件带 `post_id`，把它当 `chatKey` 的一部分（`<channel>:<post_id>`），
使同一线程内的对话落到同一会话——与 Slack 的 `<channel>:<thread_ts>` 同形。

### D5 · websocket 用已有的 `ws`，生命周期挂在 `start()` 上

`package.json` 已有 `ws@^8.18.0`（今天只被测试脚本用）。生产代码首次使用需要注意：

- 重连必须自带退避（平台重启/网络抖动都会断流），且断流期间 MUST NOT 丢消息——
  用订阅时的「上次看到的位置」续订，或落在既有的幂等层上（`bot-acceptance` 的去重键）。
- `stop()` 必须真的关掉连接，否则每次配置变更都会泄漏一条连接。

**替代方案（否决）**：短轮询 `/api/v4/posts`。否决理由：需要自己维护每个频道的游标、
会漏编辑与删除、且轮询间隔内的顺序不可靠。

### D6 · 可见面显式声明：只处理 bot 被加入的频道

`mattermost-channel` 规格里那条「未加入的频道不产生回合」在实现上是自然的：
bot 只有被加入频道才能读到该频道的 websocket 事件（平台侧的成员关系即权限）。
但**必须写进规格并测**，因为这个实例同时承载告警与运维作业面——
内部运维对话进入面向外部群聊的房间路由是真实风险，不能靠「反正收不到」默认成立。

### D7 · 适配器导出 `defaults` 但不消费

```js
export const registry = {
  outbound: { mode: "url-keyed", inbound: true },
  defaults: { copy: {...}, dispatch: {...}, timeouts: {...} },  // 给未来的配置层
  credentialFields: [...], verifyWebhook, parseMessage, sendText, qr, start,
};
```

`externalize-im-platform-adapters` 的 design D4 原文：「适配器可以导出 defaults，但它**不直接使用**
它们——lane-config.js 把它们当作默认层的一部分」。所以本 change 写 defaults 是**为那个 change 铺路**，
而不是提前实现它。今天业务层不认识这个字段，读到也不会用——这是合法的中间态。

## Risks / Trade-offs

- **[websocket 首次进生产代码]** → `ws` 到今天为止只在测试脚本里用过。风险是重连/泄漏。
  缓解：`stop()` 必须可验证（测试断言连接被关闭）；断流续订走既有幂等层而不是自建游标。
- **[30 秒窗的边界]** → D4 让回调立刻 200，但「立刻」是相对回合而言。若某次回合在 30 秒内
  就跑完，仍然按同一路径（异步 + REST）发回，**不做双路径**——两种投递方式并存会产生重复消息。
- **[形态切换]** → 部署从无公网变有公网时，形态切换需要重连。缓解：判定在 `reload()` 里，
  切换即「停旧的起新的」，与模型/凭据切换走同一条既有路径。
- **[真机验收缺口]** → 单测只能证明协议实现对。上产检查单必须点名
  「Mattermost 真机端到端待运营者在实例可用后完成」，沿用飞书/Telegram/公众号的
  「同径待验收」口径。**不得把单测绿灯写成已跑通。**
- **[与 externalize 的时序]** → 那个 change 若先落地，本 change 的 `defaults` 会被它消费；
  若本 change 先落地，`defaults` 暂时无人读。两种顺序都成立，不需要协调——这正是 D7 的用意。

## Migration Plan

1. 修 Slack 声明 + 测试派生（独立可发，先落地）。
2. 新增 `server/bots/mattermost.js` + `adapter.js` 注册一行 + 类型数组一项。
3. 前端图标与五语文案。
4. 测试：适配器自检 + 走真实路由的管线测试（握手/鉴权/回声过滤/会话键/超时纪律/形态选择）。
5. 回滚：从 `BOT_TYPES` 移除该类型即回到今天；已存在的 bot 行会变成「未知类型」被跳过并打日志
   （`reload()` 的既有行为），不会崩溃。

## Open Questions

- 实例侧是否启用 outgoing webhook 的「所有公开频道」默认？——不影响本 change 的规格与任务；
  这是部署侧的运营选择，且 D6 的「只处理被加入的频道」在平台侧已经保证了边界。
- 是否需要把 Mattermost 的 `post_id` 线程键与 Slack 的 `thread_ts` 统一成一个抽象的
  「会话边界」概念？——两者已同形（`<channel>:<thread>`），抽象化会引入一层没有第二个消费者的间接，
  暂不做。

# Design — fix-archive-consent-callback-ingress

## 为什么复用 bot webhook，而不是新开一条路由

两条路都可行，差别在「验签这份很容易写错、写错了还看不出来」的代码放几份。

| | A. 新开 `/api/archive/consent` | B. 复用 `/api/bots/webhook/:botId/:secret` |
|---|---|---|
| AES-256-CBC 解密（32 字节块、手动去 PKCS#7） | 要再写一遍 | 已有，`server/bots/wecom.js`（带自检） |
| `msg_signature`（sorted sha1） | 要再写一遍 | 已有 |
| 企微控制台里要配几条「接收消息 URL」 | 两条（应用 + 存档） | 一条 |
| 谁负责保证「已验签才解析」 | 新代码的作者 | 现有路由的既有不变量 |
| 出错时的暴露面 | 一条没有历史的新入口 | 复用被 bot 车道日常压测过的入口 |

选 B。**唯一的代价**是适配器要能区分「消息」与「事件」，而它现在把所有非 text 都当噪音——那正是本缺陷的成因，也就顺手修在同一处。

被否掉的 C 方案：让 `parseMessage` 把事件伪装成一条 message。那会让事件进 acceptance 存储、占 turn 键、可能被当成一条待回复的聊天消息。事件没有对话，不该走消息管线。

## 三层各管什么

```
企微回调 ──▶ routes/bots.js  ──▶ bots/wecom.js parseEvent   （只认 MsgType=event，交明文）
               │
               └──▶ archive/consent-ingress.js  ──▶ consent-event.js applyApprovalEvent
                        │                              （失效缓存 / 写水位 / 落 agree_state）
                        └── 只碰库，不碰缓存
```

- **适配器不碰业务**：`parseEvent` 只回 `{ event, xml, from }`。它不知道「同意」「存档」这些词，换一个事件类型（`enter_agent`、通讯录变更）照样原样交出去，要不要消费由上层决定。这条边界与 `parseMessage` 一致：适配器负责平台格式，不负责语义。
- **路由不碰存档**：路由只做「有事件 → 交给谁 → 回 200」。存档模块用动态 import 拉进来，避免把存档的依赖（node:sqlite、schema）压到 bot 热路径的启动开销上。
- **存档侧不碰缓存**：`applyApprovalEvent` 支持传 `cache`，但 cell 里的缓存属于**另一个进程**（拉取 CronJob），清了也没用。真正把两个进程连起来的是 `archive_consent_event` 水位表：`consent-api.js` 判 `entry.at >= eventAt` 才敢用缓存，所以写下水位就等于「让拉取进程下一次必须重查」。

## 失败隔离的判据（为什么必须 try/catch 到底）

企微对非 200 的处理是**重试**。于是存档侧一个可恢复的失败（库文件被锁、盘满一瞬间）会被放大成：企微重试 → 我们继续 5xx → 重试队列堆积 → bot 车道也被这条 URL 拖住。

所以：

- `parseEvent` 抛错 → 按既有逻辑回 403（**这是验签问题，不是存档问题**，403 是对的）。
- 存档消费抛错 → **只记一行日志，照常回 200 `success`**。事件丢了要能被看见（日志里有 `consent-ingress` 与原因），但不能因此伪造一个「平台没收到」给企微去重试——重试并不会让库突然能写，只会让故障窗口被拉长。
- 回 200 的代价是**可能丢一条事件**。抵这一点的是水位之外的第二道：`applyApprovalEvent` 读不懂状态时**只写水位不落结论**，下一次拉取会重新问官方接口（`check_room_agree` / `check_single_agree`）。也就是说丢掉一条事件最坏退化成今天的现状（等 TTL），不会比修之前更糟。

## `ARCHIVE_DB` 作为唯一开关

不加 `ARCHIVE_CALLBACK_ENABLED` 之类的第二个开关。理由：开闸清单里 `ARCHIVE_DB` 已是「存档通道在用」的唯一证据；再加一个开关就出现两个必须同时为真的条件，而「两处开一处忘」正是本项目反复踩的形态（声明≠挂载）。

未配置 `ARCHIVE_DB` 时：不打开库、不建文件、不写日志噪音，返回值带 `reason: "archive_db_unset"`，路由照常回 200。

注意与 kf 那条纪律的差异：kf 曾因为「没启用也建了个空 `data/kf.db`」被修过。这里**允许**在 `ARCHIVE_DB` 已配置时按需建库（schema 是幂等的），因为该 env 只在客户启用存档后写入清单——建出来的库就是拉取 job 要用的那个文件，不是孤儿。

## 不做的事

- 不把 `msg_audit_approved` 当消息入库（它不是会话内容）。
- 不在事件路径上做「立刻重查一次同意接口」：那会把一条回调变成一次出网请求，重试风暴时会打穿配额。事件只负责「作废旧结论」，查证交给拉取侧。
- 不动 `cli.mjs consent-event`：客户侧接 webhook 转发器（或本地 MQ）时它仍是合法入口，且现有测试守着它。

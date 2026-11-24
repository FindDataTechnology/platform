# Design

动机见 `proposal.md` — Why。这里是实现所需的现状事实与取舍。

## Context

**身份真源只有 Logto。** 实测：52 users / 13 orgs，`51 有邮箱 / 0 有手机号 / 0 个 SSO 绑定`。所以「收件人是谁」有唯一答案，「用什么通道触达」目前只有站内与邮箱两条。

**受众单位是邮箱，不是 Logto id。** 实测 org 成员载荷带 `primaryEmail`；而所有下游（`/api/inbox`、`cells-registry.owner_email`、`roles.assignments` 的键）都按邮箱。若身份源答 id，每条路径都要加一层 id↔email 桥，收益为零。所以 `resolveAudience` 直接返回邮箱列表，桥接层不存在。

**Logto 的托管 API 要专用 M2M 应用。** 部署的 OIDC 应用凭据打 Management API 是 `400 invalid_client`（实测）。需要一个持「Logto Management API access」角色的 M2M 应用，secret 必须带字面量 `#internal:` 前缀。env 名 `LOGTO_M2M_CLIENT_ID` / `LOGTO_M2M_CLIENT_SECRET`，未设置时广播面老实答「未配置」。

**业务角色不在 Logto。** 实测 Logto 对 `legal`/`financial` 等返回 0——它们存在网关自己的 role store（`roles.json`）。所以 `role` 受众是本地查表，`org`/`all` 才问 Logto，两者都答邮箱，无桥接。

**部署面是 65 个 cell 目录 / 39 个活跃库。** 每个 cell 是一个 owner 的独立 `server.js` + 独立 `app.db`。网关（`gateway/index.js`）持有 `cells-registry.db`，能 `ensure`/spawn cell；默认 `IDLE_REAP_SECS=0`，cell 常驻不回收。

**小程序前端存在，且已有收件箱页面。** `paas/miniapp/`（Taro），`pages/inbox/index.tsx` 读的就是 `/api/inbox`——与 web、原生客户端同一聚合端点。这意味着通知不需要新页面，**并入 `/api/inbox` 即三端可见**。

**Logto 没有 SMTP 配置。** 实测：`logto_configs` 只有 adminConsole / cloudConnection / idToken / oidc.* 等键；`fd-logto` 容器 env 里搜 `smtp` 命中 0；`docs/TEST-ACCOUNTS.md` 亦记「实例无 SMTP」。所以「用 Logto 的 SMTP」这条路**没有现成凭据可复用**。

**cell 已经能反向调网关。** `zhiyu-im-bridge.js` 用 `GATEWAY_INTERNAL_URL`（`127.0.0.1:3100`）调网关的 `/api/zhiyu/...`。这条路是本设计选 pull 而非 push 的直接依据。

**三处既有能力，边界不可越：**

| 能力 | 已有契约 | 对本设计的约束 |
|---|---|---|
| `bot-relay` | 一条消息 → 一个「按名字绑定的通道」；限速/长度/台账不存正文 | 广播的**投递层**直接复用其纪律，不重写 |
| `owner-inbox` | **只读聚合**，明确禁止新增写入路径 | 通知收件箱必须是独立存储，**不能**挂在它上面 |
| `scheduled-task-notifications` | 收件人 = 会话属主；未读按「最后更新 vs 最后查看」派生 | 广播的未读**沿用同一派生规则**，不另立已读表 |
| `agent-turn-contract` | `source=cron\|manual\|delegation\|event`；event 为外部唤醒 | 唤醒**复用 `source=event`**，不造新入口 |

## Goals / Non-Goals

**Goals**

- 一条消息发给一群人，且成本（唤醒次数）在发起时就是可见、可关的。
- 人与 agent 用同一行通知，不需要两套消息系统。
- 中心无状态：不维护 65 个 cell 的地址与存活。

**Non-Goals**

- 不做消息队列/事件总线。39 个 SQLite + cursor 足够，引入 MQ 是过度设计。
- 不做双向对话。收件人要回复，走 Chatwoot/IM 既有入口。
- 不做小程序订阅消息。`scheduled-task-notifications` 已明确它是 planned 且一次性授权不适合广播。
- 不做实时推送。pull 的延迟（秒级到分钟级）对广播场景足够。

## Decisions

### D1 受众选择器展开为纯函数，IO 与判断分离

`resolveAudience(selector, source)` 接受一个「身份源」接口，返回收件人 id 列表。纯函数意味着：可以对着 fixture 单测、可以回答「这个受众会命中谁」而不真发、可以在发之前给操作者看影响面。

**备选**：在投递循环里边查边发。否——那样「命中多少人」只有发完才知道，等于盲发。

### D2 广播记录与投递记录分离

```
broadcasts        (id, actor, audience_json, hit_count, ok_count, fail_count, created_at)
notifications     (id, broadcast_id?, recipient_kind, recipient_id, source, ref_json,
                   action_json, title, body, state, created_at, acted_at, acted_by)
```

**为什么分开**：广播是「一次动作」，通知是「一条待办」。前者要能回答「谁在什么时候发了什么给谁」，后者要能回答「我有什么没看」。合并会让两个问题都答不好。

`notifications.broadcast_id` 可空——转人工、任务完成、系统事件都会产生通知，它们不是广播。

### D3 中心只记广播，节点各自记账；分发用 pull + 单调游标

账本也分两处：广播记录在**网关**（`<DATA_ROOT>/broadcasts.db`），通知在**各 cell 的 `app.db`**。这不是实现细节——广播是部署级动作，cell 里记的账别的 cell 看不见；而通知是某个人的待办，只能落在他自己的库里。

投递计数是**测出来的**：pull 模型下只有节点知道某个收件人那一行写没写成，所以 `ok_count`/`fail_count` 从 0 起，由逐 cell 回执长起来，且回执按 `(broadcast, cell)` upsert 后重算总量（增量累加经不起重试）。发出时就把 `ok = hit` 报出去，就是那种能藏一个坏节点好几周的绿。

### D3' 分发用 pull + 单调游标，中心无状态

```
中心（网关）                        节点（cell）
  broadcasts 表                       每 N 秒：
  GET /api/broadcast/pending            GET /pending?since=<游标>
      ?since=<cursor>                   ↓ 展开成 notifications
  → 返回 since 之后的广播               推进并持久化游标
```

**为什么不是 push**：push 要求中心知道 65 个 cell 的地址、端口、存活状态——中心就变成了有状态调度器，cell 重启要重新注册，网络分区要处理重试队列。pull 把这些全消掉：节点自己知道自己在哪、自己推进自己的游标。

**游标语义**：单调递增的广播序号，不是时间戳（时钟不同步会漏/重）。节点把游标写在自己的库里，重启后从那里继续。

**为什么不需要 MQ**：65 个节点、每个节点每秒一次 `GET`（可配置成 30s），中心一次 `SELECT ... WHERE seq > ?`。这个量级用 SQLite 索引完全够，加 Kafka/RabbitMQ 只是多一个要运维的组件。

### D4 唤醒默认 `none`，且成本在发起时可见

```
wake: "none"     通知落收件箱，0 次回合
      "batch"    合并成每节点一次「你有 N 条新通知」的回合
      "immediate" 每条通知一次回合（只在收件人是 agent 时有意义）
```

**这是整个设计里最重要的一个决定。** 广播 500 人若默认立刻唤醒，就是 500 次 agent 回合——一次误操作的账单比这套系统本身的开发成本还高。默认 `none` 让「群发」的成本模型回到「写 500 行数据库」。

`immediate` 仍保留，因为确实有场景需要（紧急故障通知），但它必须显式选择，且广播记录里记下「本次唤醒了 N 个 agent」。

### D5 通知的 `ref` + `action` 是 AI native 的落点

```json
{
  "title": "订单 A-1024 需要确认",
  "ref":    { "kind": "order", "id": "A-1024" },
  "action": { "tool": "order_confirm", "args": { "orderId": "A-1024" } }
}
```

人：`ref` 变成一个可点的链接。
agent：`action` 变成一次直接的函数调用。

**关键纪律**：`action` 指向的工具必须真实存在，执行时走它**原有的权限校验**——不能因为「来自通知」就放宽。否则通知就成了权限旁路。这条写进了 spec 的 scenario。

### D6 agent 工具面沿用既有的 stdio + loopback 桥形状

新增 `server/notify-mcp.js`，与 `input-request-mcp.js` / `handoff-mcp.js` 同形：stdio 子进程 + loopback REST 桥，身份由 profile 注入的 env 决定，模型不能自报「我是谁」。

**为什么不复用 `handoff-mcp.js`**：那个工具的语义是「把人交给人类」，与「读我的收件箱」是两件事。混在一个 MCP server 里会让工具面的描述失真。

### D7 通知并入 `/api/inbox` 的既有 lane 机制，不新建页面

`server/owner-inbox.js` 已经把「读面」做成可插拔的 lane 列表（`LANE_IDS`，当前 7 个：fleet-decision / fleet-iteration / input-request / skill-candidate / persona-candidate / team-approval / flow-acceptance），每个 lane 是一条既有读路径，读面本身**不新增写入**。

通知作为**第 8 个 lane** 并入：

```
LANE_IDS += "notification"
lane 读取：本 cell 的 notifications 表（只读）
lane 输出：{ id, bucket, summary, ref, action?, state }  ← 与既有 lane 同形
```

**为什么并入而不是新建读面**：三端（web InboxPage / 小程序 pages/inbox / 原生）已经在读 `/api/inbox`，新建一个 `/api/notifications` 意味着三端各加一次请求、各写一次渲染。并入是零改动。

**为什么不破坏「读面不新增写入」的纪律**：广播投递写 `notifications` 发生在**投递侧**（`broadcast-delivery`），`/api/inbox` 只是读。这与 `owner-inbox` 的原始契约一致。

### D8 邮箱通道配在 paas，不配在 Logto

Logto 现在没有 SMTP，要配就得重启身份服务——那会影响登录与取证邮件流程。而通知只需要一个发信能力，这不值得动身份系统的边界。

**选择**：SMTP 凭据走 paas 的 env，只服务通知投递。若将来 Logto 自己需要发邀请/验证码邮件，再单独给它配一套（两套互不影响）。

## Risks / Trade-offs

- **[pull 有延迟]** 节点每 30s 拉一次 → 广播最坏 30s 才落地。Mitigation：可配置；紧急通知走 `immediate` + 更短的拉取间隔。对「通知」类消息，30s 可接受。
- **[游标丢失会导致重复投递]** Mitigation：**不靠事务**，靠幂等——`(broadcast_id, recipient_id)` 唯一约束让「重放整页」变成插入 0 行。这比要求两个 writer 共享一个事务简单，也不怕进程在任何一点崩。
- **[投递失败被游标越过]** Mitigation：失败时游标停在失败那条并回报回执，下一次 tick 重试它。越过它等于这条消息对这个收件人凭空消失。
- **[`action` 成为权限旁路]** Mitigation：spec 明确「执行走工具原有的权限校验」，并有 scenario 钉住。
- **[广播被滥用成骚扰]** Mitigation：admin-gated + 每次落审计 + 默认不唤醒（不唤醒就不会烧 token）。真正的「退订」机制本版不做，因为收件人目前都是内部客户，数量在两位数。
- **[身份真源不可达时受众展开失败]** Mitigation：fail loud（拒绝广播并说明），不降级成「发给所有人」——那是最危险的降级方向。

## Migration Plan

分五阶段，前三阶段不依赖任何外部通道：

1. **P1** 受众解析（纯函数 + 单测）+ `broadcasts` / `notifications` 表 + 本地投递（只写收件箱）
2. **P2** 网关 `GET /api/broadcast/pending` + cell 侧拉取与游标
3. **P3** agent 工具面 `notify_inbox_list` / `notify_inbox_act`
4. **P4** 外部通道：邮箱（需真实 SMTP）、IM（复用 `sendThrough`）
5. **P5** 唤醒策略：`batch` 合并（避免 N 次独立唤醒）

**回滚**：前三阶段是纯增量（新表、新路由、新工具），停掉拉取任务即回到原状；已发出的通知留在收件箱不影响任何既有路径。

## Open Questions

- **退订/静默**：现在收件人是两位数内部客户，不做。客户量到三位数时需要，届时按 org 或 role 提供静默开关。
- **SMTP 选型**：P4 的阻塞项。现网 `localhost:10025` 是空壳，接真实邮件服务才能发邮件。
- **`batch` 的合并窗口**：P5 决定，不影响 P1-P3 的任何契约。

# Design — ciyuan-account-oidc-bind

## Context

现状（`ciyuan-account-lane`）：绑定 = 客户端把词元**邮箱+密码** POST 到
`/api/ciyuan-account/connect`，服务端 server-to-server 调
`/api/v1/auth/login` 拿 access token，再调 `/api/v1/keys` 铸一把 key。
密码用后即弃、不落库不打日志——设计是诚实的，但它要求客户**交出密码**。

词元侧实测（2026-11-19）：

| 事实 | 证据 |
|---|---|
| 用户 OIDC 登录**已开启** | `GET /api/v1/settings/public` → `oidc_oauth_enabled: true` |
| 授权入口存在 | 前端 bundle：`/api/v1/auth/oauth/oidc` |
| 授权码兑换入口存在 | `/api/v1/auth/oauth/pending/exchange` |
| 其它第三方登录都关着 | `github/google/wechat/linuxdo/dingtalk_oauth_enabled: false` |

也就是说 OIDC 是这台词元上**唯一**可用的无密码登录方式——恰好是我们要的那条。

## Goals / Non-Goals

**Goals**
- 客户可以**不给密码**完成绑定，平台全程不接触密码。
- 铸 key、存 key、写凭证库这些既有链路**一行不改**——只换 access token 的来源。
- 密码入口保留为逃生口。

**Non-Goals**
- 不改词元的 OIDC 配置（已开启，改它只会增加部署差异）。
- 不改 `AUTH_MODE`。**这是本 change 最重要的一条边界**，理由见 D1。
- 不做「OIDC 账号与平台账号必须是同一人」的强制（词元侧是谁就是谁）。

## Decisions

### D1：产品面登录 ≠ 词元账号绑定，两个 OIDC 不能混

有人会问：既然要 OIDC，为什么不干脆把 ERP 的 `AUTH_MODE` 也改成 `logto`？
因为那会**打破交付包的核心要求**：

```
server/logto-auth.js:196
  const discovery = await fetchJsonWithRetry(fetchImpl, discoveryUrl, ...)
  if (!discovery.authorization_endpoint || ...) throw new Error("...incomplete")
```

`AUTH_MODE=logto` 在**进程启动时**就要连 `LOGTO_ENDPOINT` 拉 discovery + JWKS，
拉不到直接抛。而 `vertical-appliance-delivery` 的场景写死：「客户断网仍能登录并看数据」。
改成 logto ⇒ 机房断网时服务**起不来**，不是「登录不了」，是「没有服务」。

两者是不同的身份、不同的时机：

| | 谁的身份 | 什么时候需要 | 断网 |
|---|---|---|---|
| 产品面登录 | 客户员工，用**我们的** Logto | 每次访问 | **必须能用** ⇒ 机房版 `AUTH_MODE=none` |
| 词元账号绑定 | 客户的词元账号，在**我们的**词元上 | 绑定那一次 | 断网时本来就不对话 |

第二条是**一次性、有浏览器在场**的动作，走 OIDC 天然合适；第一条是**每次、可能断网**，
不能依赖外网。把两者混成「整站 logto」是把一个正确的局部改进扩大成一个错误的架构变更。

### D2：~~授权码交给平台~~ — 实测否定，改为「引导 + 客户自建 key 粘贴」

原设想（浏览器回跳 `/settings?code=...`，平台兑换）**不成立**：

```
GET /api/v1/auth/oauth/oidc/start → 302
https://auth.finddatatech.cloud/oidc/auth
  ?client_id=jm955c6cnud2yoa6tytno
  &redirect_uri=https%3A%2F%2Ftoken.finddatatech.cloud%2Fapi%2Fv1%2Fauth%2Foauth%2Foidc%2Fcallback
  &response_type=code&scope=openid+email+profile&state=<词元生成>
```

两个事实：

1. **`redirect_uri` 是词元写死的**，回它自己的 callback。浏览器不会回到 `/settings`，
   而是回 `token.finddatatech.cloud/auth/oidc/callback`（前端路由 `OidcCallbackView`），
   由**词元自己的前端**用 fragment 里的 code 调 `/api/v1/auth/oauth/pending/exchange`，
   会话落在**词元的域名**下。授权码在我们拿到之前就被消费掉了。
2. **`state` 由词元生成并校验**，不是我们生成——我方无法对这条流做 CSRF 绑定。

所以「一键 OIDC 授权、平台自动铸 key」在当前词元实现下**不可能**。

三条替代路径，以及它们各自缺什么：

| 方案 | 做法 | 缺什么 |
|---|---|---|
| A. 客户在词元侧自建 key，粘贴过来 | 平台只收 `sk-`，全程不碰密码也不碰 OIDC | 需要有「粘贴 key」入口（原设计里被移除了） |
| B. 词元开放「第三方可兑换」授权流 | 平台拿 token 换 key | **词元侧要改**，超出本仓 |
| C. 词元允许 `redirect_uri` 指向平台 | 一键授权 | **词元侧要改** |

**决定：本 change 做 A，把 B/C 登记为对词元的外部依赖。**

A 的形态：

```
① 平台卡面给一条文案 + 链接：「到词元控制台建一把 key（<链接>），回来粘贴」
② 客户在词元侧登录（OIDC 或密码，那是词元自己的事）→ 建 key → 复制
③ 回平台粘贴 sk-...  → 平台存 key，走既有凭证库写法
④ 平台全程没接触密码，也没有接触客户的 OIDC 会话
```

代价是客户多两步操作。收益是**「平台永不接触密码」这件事真正成立**，
而不是靠「密码用后即弃」这种需要相信我们的承诺。

**这条结论是本 change 最有价值的产出**：把「加个 OIDC 就行」的直觉，
变成「需要词元侧配合」的具体事实和证据，让下一个接手的人不必再撞一遍。

### D2b：粘贴 key 入口必须自己承担的安全责任

原设计（`ciyuan-account-lane`）删掉粘贴入口的理由是「端点现成，体验更好」。
现在它回来了，所以它带来的问题也必须正面处理：

- 粘贴的 key 与铸出的 key **同等对待**：写进同一个凭证存储、同样可断开、同样进凭证库。
- 卡面按来源区分（OIDC 授权 / 手贴 key / 密码），三种来源的承诺不同。
- **不校验 key 的有效性**（不拿它去打上游）：那会把「存了什么」变成一次额外调用，
  且失败原因难分辨。有效性由「测试连接」按钮显式触发（既有语义）。

### D3：密码入口保留，但降级为逃生口

客户机房里可能没有可用浏览器（纯 CLI 环境、或浏览器的 OIDC 被客户网络挡了）。
把密码入口删掉会把这些人挡在门外。

产品面：默认按钮是「用词元账号授权（推荐）」，密码入口收在一个次要位置。
卡面必须**按来源区分**说法：

| 来源 | 文案 |
|---|---|
| OIDC | 「通过词元授权绑定；我们从未见过你的密码。」 |
| 密码 | 「通过账号密码绑定；密码已在绑定后立即丢弃，未落库、未记日志。」 |

这两句不能合并成一句含糊的「已绑定」——它们是对客户的不同承诺。

### D4：兑换失败的可报错面

授权码换 token 会有几类失败，必须可分辨（否则运维只能看到「绑定失败」）：

| 现象 | 含义 |
|---|---|
| `state` 不匹配 | 可能是 CSRF，也可能是客户开了两个标签页 |
| code 已用过 / 过期 | 客户回跳慢了，或重复点了链接 |
| 词元拒绝（4xx） | OIDC 配置或授权范围问题 |
| 词元不可达 | 网络问题，与凭证无关 |

## Risks / Trade-offs

| 风险 | 处置 |
|---|---|
| 客户机房断网时**绑定**不可用 | 可接受且必须如实写在卡面：绑定是联网的一次性动作，断网时对话本来也不可用。**不影响**已有的绑定和已有 key |
| 回跳地址在机房版没有公网域名 | 回跳用相对路径（`/settings?ciyuan_code=...`），浏览器与平台同源即可，不需要公网回调 |
| `state` 存哪 | 存服务端会话（与既有的 per-identity 存储同源）；单租户下没有会话时退回一个短 TTL 的一次性记录，**不用内存全局 map**（多进程会失配） |
| 两条入口并存导致代码分叉 | 铸 key 之后的部分完全共用；分叉只在「怎么拿到 access token」这十几行 |

## Migration Plan

1. 加 `state` 生成/校验与新路由（`GET /api/ciyuan-account/oidc/start`、
   回跳处理）；**不动**既有 connect
2. 抽出 `exchangeCodeForToken()`，与 `loginForToken()` 并列
3. 铸 key 及之后共用
4. 卡面按来源区分文案
5. 真机验：OIDC 绑定走通 + 断言平台日志/磁盘里检索不到密码（本来就不该有）

回滚：删掉新路由即回到「只有密码入口」，已绑定的 key 不受影响。

## Open Questions

- **词元侧我们是不是一个注册好的 OIDC 客户端？** `oidc_oauth_enabled: true` 说明
  词元**作为 OIDC 客户端**连我们的 Logto。那我们要走的是同一条授权页
  （用户视角就是「用寻数账号登录」）。**待实测**：`/auth/oauth/oidc` 的
  `redirect_uri` 是否允许我们指向 `/settings`，还是要预注册。这决定 D2 的回跳怎么落地，
  是实现第一步要验的。

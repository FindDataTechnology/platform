## Why

`ciyuan-account-lane` 的绑定流程要求客户**把词元账号密码交给平台**：服务端
server-to-server 登录、铸 key、密码用后即弃。这套设计本身是诚实的（密码不落库、
不打日志），但它有一个前提从未被质疑：**客户必须愿意把密码给出去**。

用户裁决（2026-11-19）：不该。「能不给密码就不给」。

而词元**已经有面向用户的 OIDC 登录**——本 change 立项时实测确认：

```
GET /api/v1/settings/public → { "oidc_oauth_enabled": true, "oidc_oauth_provider_name": "OIDC" }
前端 bundle 里的授权端点：/api/v1/auth/oauth/oidc（另有 /auth/oauth/pending/exchange）
```

也就是说，客户完全可以在词元自己的授权页上登录（浏览器直连我方的 Logto），
然后把**授权结果**交给平台，而不是把密码交给平台。平台依然只拿到一把可吊销、
可限额、可追溯的 `sk-` key。

顺带解掉一个具体的卡点：`single-tenant-model-lane` 的 6.1（真机对账计费主体）
停在这一步——跑真实绑定必须有人把密码交给容器，而这一步既不该自动化也不该由
agent 去做。有 OIDC 之后，绑定可以在一台**有浏览器的机器**上完成，凭据不经过对话、
不经过磁盘。

**这不是「把整站改成 AUTH_MODE=logto」**。那件事在本 change 立项时一并论证过并
否决：`server/logto-auth.js:196` 在进程启动时拉 `LOGTO_ENDPOINT` 的 discovery，
拉不到直接 throw —— 交付包要求「客户断网仍能登录」，改成 logto 会让机房断网时
**连服务都起不来**。产品面登录与词元账号绑定是两个不同的 OIDC，不能混为一谈。

## What Changes

**前置实测改写了方案**（design D2）。实测
`GET /api/v1/auth/oauth/oidc/start` 返回 302 到 `auth.finddatatech.cloud`，其中：

- `redirect_uri` **由词元写死**回它自己的 callback，不接受我们指定
- `state` 由词元生成并校验

于是授权码在词元自己的前端里就被消费掉了，**平台拿不到**——「一键 OIDC 授权、
平台自动铸 key」在当前离线实现下不可能。要求词元开放第三方可兑换流或允许自定义
`redirect_uri`，都属于**词元侧改动**，超出本仓。

所以本 change 做的是**能立刻成立的替代路径**：

- 恢复**粘贴 key** 入口：客户在词元控制台（用他自己的 OIDC 或密码登录）建一把 key，
  粘贴回平台。平台全程不接触密码，也不接触客户的 OIDC 会话。
- 卡面按来源三分：OIDC 授权 / 手贴 key / 密码，承诺各不相同，MUST NOT 合并成一句。
- 把「一键授权需要词元侧配合」登记为外部依赖，附实测证据。

**不做**：不改 `AUTH_MODE`（design D1 论证过：`logto` 让进程启动就依赖外网，
违反交付包的断网登录要求）；不改词元的 OIDC 配置（那是别人的仓）。

## Capabilities

### Modified Capabilities

- `ciyuan-account`: 恢复**粘贴 key** 入口作为「平台不接触密码」的可行路径；
  绑定来源从二值扩为三值（OIDC 授权 / 手贴 key / 密码），三者的客户承诺各不相同。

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

- `POST /api/ciyuan-account/connect` 增加 **OIDC 授权码**这条入口：平台拿到授权码后
  用它换取词元的 access token，再走**既有的**铸 key 流程。
- 授权码由**浏览器**在词元授权页取得，平台不接触密码。
- 保留密码入口（它是逃生口：客户没有可用浏览器时仍能绑），但产品面默认引导走 OIDC。
- 卡面文案按来源区分：「通过 OIDC 授权绑定」与「通过密码绑定」不是同一句话——
  前者可以理直气壮地说「我们从未见过你的密码」。

**不做**：不改词元的 OIDC 配置（它已经开着，改了反而增加部署差异）；不改
`AUTH_MODE`（产品面登录与这件事无关，见上）。

## Capabilities

### Modified Capabilities

- `ciyuan-account`: 绑定流程新增 OIDC 授权码入口，与既有密码入口并存；新增
  「平台不接触密码」这条可验证的断言。

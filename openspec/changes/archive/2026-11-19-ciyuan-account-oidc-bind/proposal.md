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

**实施过程中推翻了两版方案，最终结论是「几乎不用改代码」。**

### 第一版被实测否定：一键 OIDC 授权不可能

`GET /api/v1/auth/oauth/oidc/start` → 302 到 `auth.finddatatech.cloud`，其中
`redirect_uri` **写死**回词元自己的 callback，`state` 由词元生成并校验。
授权码在词元自己的前端（`OidcCallbackView`）里就被 `pending/exchange` 消费掉了，
**平台拿不到**。要改这一点需要词元侧配合，超出本仓。

### 第二版被实测否定：粘贴入口早就存在

我据此准备「恢复粘贴 key 入口」，实现完才发现整条链**三层都在**：

```
设置页「已有调用键？直接粘贴」（CiyuanAccountConnectPanel）
  → POST /api/lines/wanxing-caller/credential（line-credentials.js，带形状校验）
  → lineCredentials.store(...)
  → status() 投影成 source: "pasted-key"
```

我加的第二条 `/api/ciyuan-account/paste` 已删除（提交 `c009acdfb`）——
两套存储入口意味着两套断开/失效语义，迟早漂移。

### 本 change 真正剩下的

**只做两件小事 + 一份证据**：

1. 卡面按来源三分的文案（粘贴 / 平台代铸 / 未来 OIDC）——现有实现只区分了
   `pasted-key` 与其它，没有把「我们从未见过你的密码」这句话说出来。
2. 把两条实测结论写进 design 与调用点注释，附可复现的证据，
   让下一个想「加个 OIDC 就行」的人不必再撞一遍。

**不做**：不改 `AUTH_MODE`（design D1：`logto` 让进程启动就依赖外网，违反断网登录要求）；
不改词元；不重造粘贴入口；不实现假的一键授权按钮。

## Capabilities

### Modified Capabilities

- `ciyuan-account`: 绑定来源必须可辨——卡面按「粘贴 key / 平台代铸 / OIDC」分别表述，
  MUST NOT 用一句「已绑定」盖过差异。这是本 change 唯一的代码改动面。

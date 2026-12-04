# Proposal

## Why

公开的智语访客路由把 `?tty=` / Cookie `zy_guest=` 原样交给 `verifyGuestPass`（`gateway/zhiyu/index.js:423,472`），而它在 `gateway/zhiyu/guest-auth.js:72` **先** `crypto.timingSafeEqual`、**后** 才可能失败：

```js
crypto.timingSafeEqual(Buffer.from(hmac(secret, body)), Buffer.from(mac))
```

`timingSafeEqual` 对不等长输入抛 `RangeError: Input buffers must have the same byte length`。攻击者只要请求 `/zhiyu/widget/<公开 token>?tty=a.b`（或带 `zy_guest=a.b` Cookie）即可触发；路由是 async handler（Express 4 不接异步 rejection），于是成为 unhandledRejection，`gateway/process-guards.js:41-60` 对非连接类异常 `process.exit(1)` —— **一个无需登录的畸形字符串即可打死整个 gateway，全部 cell 一起失联**。

取证：直接调用 `verifyGuestPass('s','a.b')` 抛 `RangeError: Input buffers must have the same byte length`。

## What Changes

- `verifyGuestPass` 先比较 MAC 与期望值的字节长度；不等长直接返回 `null`（安全失败），只有等长才进 `timingSafeEqual`。
- 不改签名格式、不放松校验：正常 token 仍必须 MAC 正确且未过期。

## Impact

- 能力：`zhiyu-website-embed` 访客通道的输入校验。
- 文件：`gateway/zhiyu/guest-auth.js`。
- 风险：低——只把「抛异常」改成「验不过」；合法 pass 行为逐字节不变。
- 负例：错误 secret 的合法形状 token 仍返回 null（长度相等但 MAC 不符，走 timingSafeEqual 分支）。

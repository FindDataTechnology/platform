# Tasks

## 1. 长度先于 timingSafeEqual

- [x] 1.1 `verifyGuestPass`：`expected = Buffer.from(hmac(...))`、`presented = Buffer.from(mac)`，`presented.length !== expected.length` 时返回 `null`，否则才 `timingSafeEqual`。
- [x] 1.2 注释说明为什么必须先比长度（畸形 `?tty=a.b` 不得打崩进程）。

## 2. 验收

- [x] 2.1 单测 `scripts/test-zhiyu-guest-pass-mac-length.mjs`：6 种畸形 MAC 不抛且返回 null；async 路由形状 `doesNotReject`；正常签名 token 仍验证通过；错误 secret 仍拒绝。
- [x] 2.2 红证：复跑未修代码，两条畸形用例均 `RangeError: Input buffers must have the same byte length`；修后全绿。

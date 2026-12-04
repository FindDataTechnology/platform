# Proposal

票据: finddata-92

## Why

cell 的 `mpUserFromToken`（`server/auth.js:513-519`）只校验签名，**不校验令牌的 `kind`**。而 app/steward 设备令牌与小程序令牌用同一个 `MP_TOKEN_SECRET` 签发、同一 `verifyMpJwt` 校验（`gateway/app-auth.js`）：

- `kind: "steward"` 的桌面上报设备令牌，按 `add-cell-lifecycle 4.1` 只应打开上报门，**不得**成为账号完整会话；
- 网关侧 `sessionEligibleToken`（`gateway/app-auth.js:214-219`）已显式排除 steward；
- cell 侧却把它当成 `{ email, groups, mp:true }` 的完整身份，于是上报令牌可访问 `/api/catalog`、文档、以及所有用户面。

网关与 cell 是两条身份入口，只有一侧收口 = 另一侧仍是后门。

## What Changes

1. `mpUserFromToken` 在返回身份前检查 `payload.kind`：`steward` ⇒ 返回 null（不建立会话）。
2. 小程序令牌（无 `kind`）与 `kind:"app"` 设备令牌行为不变。

## Impact

- 文件：`server/auth.js`。
- 风险：极低——只收紧 `steward` 一种显式标记的令牌；小程序/app 令牌无 `kind` 或 `kind:"app"`。
- 负例自证：用 `MP_TOKEN_SECRET` 签一个 `kind:"steward"` 的令牌访问受保护路由 ⇒ 401；同密钥签的无 kind / `kind:"app"` 令牌 ⇒ 200。

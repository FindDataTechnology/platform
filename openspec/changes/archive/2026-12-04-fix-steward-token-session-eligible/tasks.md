# Tasks

## 1. kind 校验

- [x] 1.1 `server/auth.js` `mpUserFromToken`：`verifyToken` 返回 `kind === "steward"` 时返回 null；无 kind / `kind:"app"` 不变。

## 2. 红绿 + 负例

- [x] 2.1 新增 `scripts/test-mp-token-kind.mjs`：直接调用 `mpUserFromToken`，steward ⇒ null；无 kind ⇒ 身份；`kind:"app"` ⇒ 身份。
- [x] 2.2 定向跑 `node --test scripts/test-mp-token-kind.mjs`，红→绿。

# Tasks

## 1. fail-closed 网关门

- [x] 1.1 `binding-mint.js`：`fromGateway` 改为「secret 为空 ⇒ 拒绝；常数时间比较通过 ⇒ 从 `x-forwarded-email` 返回身份，否则拒绝」。三个路由（mint/mint-batch/revoke）都用返回的身份，不再读 body.email 作为身份。
- [x] 1.2 `gateway-turn.js`：同样的门；owner 由已认证的 `x-forwarded-email` 给出。
- [x] 1.3 更新两处文件头注释，去掉「缺 secret 降级为 loopback 信任」的说明。

## 2. 红绿 + 负例

- [x] 2.1 新增 `scripts/test-binding-mint-route.mjs`：无 secret ⇒ 401 且未铸密钥；有 secret 但错误/缺失 header ⇒ 401；有正确 secret + `x-forwarded-email` ⇒ 200（body.email 即便是别人也不影响身份）。
- [x] 2.2 扩展 `scripts/test-gateway-turn.mjs`：默认（无 secret）也要求 401，用例显式提供 secret；新增「无 secret + 伪造 header ⇒ 401 且未跑回合」负例。
- [x] 2.3 定向跑 `node --test scripts/test-binding-mint-route.mjs scripts/test-gateway-turn.mjs`，红→绿。

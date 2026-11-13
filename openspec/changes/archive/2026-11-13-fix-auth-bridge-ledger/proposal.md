# fix-auth-bridge-ledger

## Why

`server/auth.js` 的 `INTERNAL_BRIDGES` 里有 `input-request-bridge@internal`（`add-input-request-cards`
落地的提卡桥：`POST /api/input-requests` + `GET /api/input-requests/:id(/wait)`），但
`openspec/specs/auth/spec.md` 的**内部桥台账表里没有这一行**。台账自己的 requirement 已经写明这条纪律：

> the change SHALL update this requirement in the same landing
> （and：a door that is not written down is a door nobody audits）

`scripts/test-auth-trust-boundary.mjs` 的「the spec's internal-bridge table equals INTERNAL_BRIDGES」
因此在 **main 上是红的**（`input-request-bridge@internal` 只在代码一侧）。这不是文档欠账，是**信任
边界被悄悄放宽了一扇门**：提卡桥信任子进程自报的 owner，正是那种必须逐字写下来才审得动的门。

## What Changes

- `auth` 的「Trust boundary and scope」requirement：内部桥台账补一行
  `input-request-bridge@internal`，写明 scope（`POST /api/input-requests`；`GET /api/input-requests/:id`
  与 `/wait`）与 route 侧归因（owner 来自子进程 per-user profile env；**作答/取消永远不走这扇门**，
  它们必须带真实登录身份，否则共享会话里的人能替我填表）。
- 其余正文与 7 条 scenario 逐字保留（含「the ledger and the code agree」）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `auth`：台账表补一条内部桥（不新增/不放宽任何代码路径——代码早已如此，这次只是把门写进台账）。

## Impact

- 文档：`openspec/specs/auth/spec.md`（经 archive 合入，不手改）。
- 代码：无。数据：无。
- 判据：`node --test scripts/test-auth-trust-boundary.mjs` 6/6（当前 5/6）。

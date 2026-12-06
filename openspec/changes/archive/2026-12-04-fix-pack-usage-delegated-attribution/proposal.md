# Proposal

## Why

委派回合与「补答」回合没有真实 web 用户，注入时把 `turn.origin.user` 写成 `null`：

- `server/delegation-aggregator.js:262`（舰队裁决回合）
- `server/routes/input-requests.js:210`（结构化输入补答回合）
- `server/dsh-events.js:352`（`finishTurn` 直接取 `T.origin?.user ?? null`）

`finishTurn` 用它写 `pack_usage_events.user_email`，而聚合口径是 `COUNT(DISTINCT user_email)`（`server/usage-telemetry.js:108`）——**SQL 的 COUNT(DISTINCT) 忽略 NULL**。结果：一个只通过委派被使用的 pack，`activeUsers = 0`、`weeklyActivePacks` 不计入，周活/内容决策读到的是假零。

## What Changes

- `finishTurn` 归因回退到 cell owner：`T.origin?.user ?? ctx.cellUserEmail ?? ctx.runtimeOwnerEmail`（一个 cell 一个用户，这是真实归属）。
- 两个注入点直接用已知 owner 填 `origin.user`：补答回合用 `request.ownerEmail ?? meta.owner`，委派裁决回合用 `ctx.cellUserEmail ?? ctx.runtimeOwnerEmail`。
- 真实 web 用户的回合不受影响（origin.user 非空时优先）。
- 确实无从得知 owner 时仍记 NULL（不编造身份）。

## Impact

- 能力：`pack-usage-telemetry` 的归因与周活口径；`agent-delegation` / `input-requests` 回合归属。
- 文件：`server/dsh-events.js`、`server/delegation-aggregator.js`、`server/routes/input-requests.js`。
- 风险：低——只补一个回退值，不改聚合 SQL、不改表结构。
- 负例：有真实 web 用户时不得被 owner 回退覆盖；无任何 owner 信息时仍为 NULL。

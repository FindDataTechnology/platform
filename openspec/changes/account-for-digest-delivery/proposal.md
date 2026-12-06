# account-for-digest-delivery（paas 侧实施 change）

跨仓 change：任务总表在 finddata-openspec 仓 `changes/account-for-digest-delivery`（规范 delta 落 `fleet-digest-delivery`，六条 ADDED requirement）。本仓只承载对既有能力 `fleet-owner-iteration` 的增量——报数 digest 的投递记账语义。

## Why

投递通道（订阅专属会话）在宿主 DB 未就绪时**静默返回而不抛错**，`runDueDigests` 的 catch 永远不触发，订阅被记成已处理而订阅者什么都没收到——「送达才记账」缺失。2026-11-13 首次真投递 11 条全 `[object Object]` 的教训同源：一条定时器驱动的投递如果失败也被记成处理过，订阅就退化成装饰。

## What Changes

- `server/fleet-digest.js`：`runDueDigests` 循环开头加 `chatHistory.canMirror()` 可写探针（不可写→`failed`，不推进时点、不跑 renderDigest）；catch 分支不再 `touchDigestRun`，只计 `failed` 并 warn。故意跳过（归档/归属不符）保持推进 `last_run_at`。
- `out` 计数补 `failed: 0` 初值（原缺初值，`out.failed += 1` 得 NaN）。
- `chat-history.js` 导出 `canMirror()`（返回 `db.isDbReady()`）——已存在于 gitee/main。
- 读面：`DigestSub` 加 `lastSentAt`；`OwnerBoardStrip` 订阅按钮旁渲染「尚未投递 / 上次投递 <时间>」；i18n 5 语言。

## Impact

- Affected specs: `openspec/specs/fleet-owner-iteration`（ADDED：投递失败不得推进周期、故意跳过与失败可区分、投递状态对订阅者可见、可写性判定不得依赖异常）
- Affected code: server/fleet-digest.js、chat-history.js、server/routes/fleets-db.js（已有 last_sent_at）、web/src/lib/fleet-owner-api.ts、web/src/components/fleet/OwnerBoardStrip.tsx
- 与常务岗摘要车道（fleet-delegation-digest.js，失败不推进时点）语义对齐——两条 digest 车道同一投递语义。

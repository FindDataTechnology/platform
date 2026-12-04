# Proposal

## Why

`readSessionFromCell`（`gateway/index.js:884-935`）把**两种失败**都收敛成 `status 0`：

- 连接被拒（cell 进程真死了）——应当自愈：`registry.stop(owner)` 后重新 `ensure`；
- 读超时（15s `http.request timeout`）——cell **还活着**，可能正在跑 owner 的长回合。

于是任何持分享链接的人（无需登录）只要慢读，就让 owner 的 cell 超时，进而 `registry.stop()` 杀掉一个正在工作的活 cell——公开读面变成可反复停掉 owner 回合的开关。

## What Changes

- 超时单独记为 `status 504`，不再触发 `registry.stop`；调用方 `POST /api/share` 对外返回 504。
- 自愈重试**仅限** `error.code === "ECONNREFUSED"`（进程确实不在了）；`ECONNRESET`、超时、其他错误都不动进程。
- 读超时改为 `SHARE_CELL_READ_TIMEOUT_MS`（默认仍 15s），供测试缩短。

## Impact

- 能力：`session-share` 的 owner-cell 读取与自愈。
- 文件：`gateway/index.js`。
- 风险：低——自愈面收窄；已死 cell 的恢复行为不变（仍是拒连才重 spawn）。
- 负例：超时后同一 cell 仍可正常服务普通分享读。

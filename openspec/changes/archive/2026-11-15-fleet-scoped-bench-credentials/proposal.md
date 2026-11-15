# fleet-scoped-bench-credentials

## Why

`BENCH_FLEET_TOKEN` 今天是平台进程级 env（`mcp.example.json` 的 envRefs → `dsh-profile.js:1040-1056`
按 `scopedEnv?.[ref] ?? process.env[ref]` 解析，而 `scopedEnv` 只覆盖 `SEARCH_*`），于是**每个
dsh 子进程拿同一枚令牌**。实测（2026-11-14，`add-bench-ops-tools` tasks 3.2）：一个 cell 一个
dsh 子进程、同一子进程服务多支舰队的岗位回合——第二支持有 bench 凭据的舰队一出现，所有舰队
在机器面上就是同一个身份：谁的活都能领、回写都记在同一支名下，按设计该拦的 403「不是本舰队的
活」被一个共享值抹平。这是 `add-bench-ops-tools` 3.2 三条出路里的①，也是已归档的
`bind-bench-proposal-identity-to-credential` 挂账 7.1（D2 ①）点名要另立的 change。

## What Changes

- **新增凭据存储面**：cell 本地 `fleet_credentials(fleet_id, kind, token, updated_at)`
  （`server/routes/fleets-db.js` 同库），加管理写路径（写/轮换走平台 API，复用既有
  `dshUpdateMcp` 补丁重写链路在轮界投递）。
- **成员补丁按舰队取凭据**：`writeMemberMcpPatch`/`applyMemberOverrides`（已在产，fd-memory/
  fleet/library 三处先例）加 bench 分支——「岗位→舰队」唯一可解析时，用该舰队的凭据行覆盖
  bench-proposal / bench-ops 两行的 `BENCH_FLEET_TOKEN` 与 `BENCH_FLEET_REF`。
- **解析不出就整行省略（MUST NOT 回落共享值）**：多岗歧义、无凭据行、凭据行指向不存在的
  舰队（幽灵）——三种形态一律让 bench 行在补丁里缺席。可见的缺失优于静默的共用身份。
- **共享补丁的可判不变式**：串行车道的共享补丁只在「该 cell 恰有一支持 bench 凭据的舰队」时
  携带那一枚；≥2 支 ⇒ 共享补丁不带 bench 行（能力授予按成员，不按 cell）。
- **判据闸延伸幽灵教训**：凭据行指向的 `fleet_id` 必须在 `fleets` 表里存在；缺失即红
  （同 `check-bench-fleet-binding.mjs` 抓过的形态）。
- 不做派生：SEARCH_RELAY 先例是 HMAC 派生（`deriveScopedToken`），但 bench 令牌由知验台签发、
  对端不认派生值 ⇒ 只能查表，不做主钥派生。

## Capabilities

### New Capabilities
- `fleet-scoped-credentials`: 舰队级凭据的存储、按成员解析与投递——谁能拿到哪枚令牌、
  解析不出时补丁里是什么、轮换怎么到达子进程。

### Modified Capabilities
<!-- 无：bench-fleet-proposal-identity 的「单舰队前提可判不变式」按现状保留；本 change
     在其上补存储面与按成员投递，不改已归档的四条 Requirement。 -->

## Impact

- `server/routes/fleets-db.js`（新表 + 写路径）、`server/fleet-credentials.js`（新，解析/校验）、
  `dsh-profile.js`（`writeMemberMcpPatch`/`applyMemberOverrides` 加 bench 分支；共享补丁组装处
  加单舰队判定）、`server.js`（`composeMemberMcpPatch` 身份解析处）、一个管理 API 路由、
  判据脚本与单测。
- 生产配置：`platform-secrets.BENCH_FLEET_TOKEN` 保留为引导值（种子迁移：为
  `fleet_1793422472811_i28xac` 建第一行凭据），不改镜像即可生效的部分=补丁组装与存储；
  `dsh-profile.js` 在镜像里 ⇒ 该文件改动需随下一次平台出片滚动，**出片窗口遵守「镜像/GitOps
  同一时刻只允许一个会话在动」的约定**。
- 与 `add-bench-ops-tools` 3.2 的关系：本 change 落地后，3.2 的「只留条目不挂生产 pack」
  解除条件达成，接线由那条 change 自己收尾。

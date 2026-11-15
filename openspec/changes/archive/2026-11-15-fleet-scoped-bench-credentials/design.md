# Design — fleet-scoped-bench-credentials

## D1 为什么不是派生（与 SEARCH_RELAY 先例的分叉）

`SEARCH_RELAY` 的 per-cell 令牌走 HMAC 派生（`services/search-relay/scoped-token.js:35`，
`wsrc-<scope>-<mac>`），对端 relay 在同一仓里用 `verifyScopedToken` 验 MAC。bench 令牌由
**知验台签发**（`lbc_…`，登记行在对端库），平台派生的任何值对端都不认 ⇒ 只能**查表**。
这条分叉决定了本 change 必须新建存储面，而不能抄 `SEARCH_RELAY_SCOPED_MASTER` 的形状。

## D2 存储面：cell 本地库，与舰队同库

- 表：`fleet_credentials(id, fleet_id, kind, token, updated_at)`，`(fleet_id, kind)` 唯一。
  放 `server/routes/fleets-db.js`（与 `fleets` 同一个 per-cell 库）——凭据跟着舰队的归属走，
  cell 删库重建时凭据与舰队一起消失（不留孤儿；幽灵舰队的教训就是「身份没跟着实体走」）。
- 写路径：管理 API `PUT /api/fleets/:fleetId/credentials/:kind`（body: token），服务端校验
  fleet 存在、token 形状（bench=非空、长度下限），写行后触发既有 `ctx.dshUpdateMcp` 重写链路。
  读路径不暴露 token 明文（列表只回 kind/fleet_id/updated_at/指纹后 4 位）。
- 不放 platform-secrets：Secret 是进程级的，等于把多舰队又压回一枚值；保留现有
  `BENCH_FLEET_TOKEN` env 只作**引导种子**（迁移步骤：为在役的 `fleet_1793422472811_i28xac`
  建第一行），引导完成后 env 仍是回退值——见 D4 的红线：回退值只允许在「恰一支」判定里使用，
  不允许成为成员补丁的回落。

## D3 解析与投递：走成员补丁，不走轮间重启

- **worker 车道（主路）**：`server.js composeMemberMcpPatch` → `dsh-profile.js
  writeMemberMcpPatch`/`applyMemberOverrides`（fd-memory/fleet/library 已在产同形）。
  在 applyMemberOverrides 加 bench 分支：identity 已在 `server.js:1900-1955` 解析（唯一）时，
  读该舰队的凭据行，覆盖 bench 两行的 env 值。**缓存键必须从 persona 扩成
  `persona + fleetId`**（现键 `member-<persona>` 在同 persona 跨舰队时会撞——两个舰队各有一个
  同名 persona 时，后者拿到前者的补丁，这是比共享令牌更糟的串号）。
- **串行车道**：共享补丁只在「恰一支」时携带（见 spec）。判定读同一张表，组装时现算，
  不缓存（表写有管理路径触发重写）。
- **轮换投递**：写路径触发 `dshUpdateMcp`（`server.js:1049`），凭据值变了走
  `authorizationHeadersChanged` → `credentialDelivery.onCredentialChange`（忙时轮界投递）——
  与 line-credential renewal 同一条链，不新造投递机制。成员补丁是 spawn 时读的，worker
  重启即取新值。
- **身份解析失败的形状**：`memberIdentityForPreset` 歧义（`server.js:1349-1360` 明写拒绝猜）
  / 无凭据行 / 幽灵 fleet_id ⇒ bench 行缺席 + 一次性 warn 点名原因。缺席是**可见缺失**：
  agent 看不到工具，不会拿着别人的身份办事。

## D4 刻意不做的事

- **不做 envRefs 回退**：`scopedEnv?.[ref] ?? process.env[ref]` 的回退语义对凭据是错的——
  403「未登记」会被伪装成 401「没凭据」，且第二支舰队一出现就静默共用。成员补丁里 bench
  的取值是「有行覆盖、无行删行」，不是「有行覆盖、无行回退」。
- **不做按轮重写共享补丁**：共享 child 换凭据值必须重启（HMR 不递凭据，2026-10-24 生产实历），
  轮间重启的代价换不来身份正确（共享 child 本来就服务多舰队）⇒ 串行车道的正确解是
  「≥2 支就不带」，而不是「每轮换一枚」。
- **不把凭据写进 pack/patch 面**（3.2 出路②）：凭据随 pack 走会扩大落点面，且与
  「pack 是模具」的裁决方向相反。

## D5 判据

`scripts/check-fleet-credential-store.mjs`（只读，`--fleets-json -` 从 pod 喂、可离线复跑，
沿用 `check-bench-fleet-binding.mjs` 的形状）：逐行判 fleet 存在、kind 已知、token 非空；
统计可解析成员数与缺席原因分布；读不到库 exit 2。自证：注入幽灵行/歧义 persona/健康行
三档。

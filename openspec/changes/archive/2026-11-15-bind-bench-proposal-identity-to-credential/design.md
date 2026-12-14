## 上下文

两套面并存，且互不互换：

| | 会话面（现在用的） | 机器面（应当用的） |
|---|---|---|
| 地址 | `POST /api/d/{domain}/proposals` | `POST /api/v1/distribution/{domain}/proposals` |
| 凭据 | `BENCH_CONSUMER_TOKEN`（`lbk_`，代表**人**） | `X-Consumer-Token`（`lbc_`，代表**登记行**） |
| 身份来源 | 请求体 `source` 字符串（自称） | 令牌 → `distribution_consumers.fleet_ref`（派生） |
| 拒绝越权 | 只能靠 `strict` 查「这个 ref 登记过没有」 | `may_submit_as_source(source, fleet_ref)` 直接 403 |
| `authenticated_as` | 该用户 | `None`（`agent:`/`user:` 不可冒充） |

2026-11-14 负证（只读、必拒路径，未落库）：无令牌 → `401 缺少机器凭据：X-Consumer-Token 请求头`；
带本体建设舰队的令牌却写 `fleet:fleet_0000000000000000_deadbe/m_x` → `403 source 必须形如
fleet:fleet_1793422472811_i28xac/<post>；got …（机器面只能以自己的身份提交）`。

## D1 为什么是切面，而不是「加强会话面的校验」

会话面的凭据**代表一个人**。只要它还是入口，提案的认证主体就还是人，`submitted_by` 就只能是
自述——服务端没有「这个人属于哪支舰队」这一事实可查（`fleet_members` 在 cell 库、且一人可属多支）。
加校验只能越加越像在猜。机器面把「谁在说话」从请求体移到凭据，是唯一不需要猜的形态。

**放弃的方案**：在会话面上要求 `source` 与用户在某张表里的舰队归属一致。否决理由：一人可属多支
舰队（生产实测：同一 owner 名下 16 支近期在跑的舰队），「人 → 舰队」不是函数，判不出来。

## D2 令牌作用域：三个选项与本次选择

问题：`BENCH_FLEET_TOKEN` 是**平台进程级** env（`dsh-profile.js` 的 `envRefs` 解析是
`scopedEnv?.[ref] ?? process.env[ref]`，而 `scopedEnv` 目前只覆盖 `SEARCH_*`）。`bench-proposal`
虽在 `SHARED_SATELLITE_SERVERS` 里，却被 `isShareableSatellite` 因「带 envRefs」跳过 ⇒
**每个 dsh 自 spawn 一份、吃同一枚令牌**。

- **① fleet 维的 scopedEnv（终态）**：组装 profile 时按「这一轮属于哪支舰队」派生该舰队的令牌
  （来源：cell 库的 `fleet_credentials(fleet_id, ref, token)` 或平台侧的等价物）。优点：身份与实体
  一一对应，第二支舰队出现时不需要任何人记得改配置。代价：新增一张凭据表 + 写路径 + 轮换策略；
  并且要在「turn → fleet」这条已知链路上取值（`fleet_runs`/`member_turn_events` 都带 `fleet_id`）。
- **② 凭据随 pack 走**：把 fleet 级 env 写进该 cell 的 `config.env` 而非 `envRefs`。优点：改动小。
  代价：凭据进入 pack/补丁面，等于把「谁持有什么凭据」摊到更多落点，需要另一条卫生约束。
- **③ 承认单舰队前提，并做成可判的不变式**：同一时刻只有一份 pack 声明 `bench-proposal`，或
  每个声明方各持自己的令牌；违反即红。

**本次选择：③（立即）+ ①（设计，随后）**。理由：今天的事实是 10 份 pack 中只有 1 份声明
（`docs/fleet-templates/staging/source-snapshot.json`），切面后行为与现状等价且身份更强；
但「只有一份」是**快照**，不是判据，所以必须同时把它变成闸（见 D5）。② 不选：它把凭据面扩大
到 pack，且与「pack 是模具」的既定裁决方向相反。

## D3 本地先判自称（fail fast）

新增可选 `BENCH_FLEET_REF`。若 `source` 的 `fleet:` 前缀与之不符，**在发请求之前**拒绝，
并在消息里给出「你自己的 ref 是什么」。服务端同样会 403，但一趟往返换不来这句提示，
而这句话正是岗位提示词里最缺的那块（它今天只知道写 `{{fleetContext}}`，不知道**自己**是谁）。

不做自动改写（把错 ref 悄悄改成对的）：那会把「岗位搞错了自己的身份」这件值得报的事变成静默修正。

## D4 失败形状（沿用既有纪律，不新增分类）

| 情形 | 形状 | 依据 |
|---|---|---|
| `BENCH_URL` / `BENCH_FLEET_TOKEN` / `BENCH_PROPOSAL_DOMAIN` 缺失 | 配置类错误，**零请求** | 与 `bench-ops-client` 同一条纪律 |
| 对端 404（该面未上线） | `not_deployed`，消息点名 `BENCH_URL` 与确认动作 | 不把 404 读成成功 |
| 403（自称不符 / 未登记 / 已吊销） | 原样透传 detail，`retryable=false` | 重试改不了身份 |
| 422（kind/依据/词表） | `invalid`，逐字带原文 | 岗位要按原文改依据 |
| 5xx / 超时 | `retryable=true` | 与既有分类一致 |

## D5 判据（把 ③ 从「我记得」变成「违反就红」）

新增只读闸（`paas/scripts/check-bench-proposal-declaration.mjs` 或等价物），两条判据：

1. **声明面唯一**：读 `docs/fleet-templates/staging/source-snapshot.json`（以及将来 pack 真源），
   声明 `bench-proposal` 的 pack 集合大小 ≤ 1；>1 且这些 pack 未各自持有独立令牌 ⇒ 命中。
2. **令牌 ↔ 登记一致**：用 `BENCH_FLEET_TOKEN` 打机器面读 `fleet_ref`，与「声明该面的 pack 所属
   舰队」比对；不一致即命中（这正是 `check-bench-fleet-binding.mjs` 已经证过的那条，
   本 change 只是把它接到「谁声明了这个面」上）。

退出码 0/1/2，**判不出不许当绿**（读不到快照、取不到令牌、对端不可达都退 2）。

## D6 顺序、回滚与验收

顺序（每一步都可独立回滚）：
1. 客户端加机器面目标 + 本地前缀校验，**默认仍走会话面**（行为零变化，先让测试与文档落地）。
2. 配置加 `BENCH_FLEET_TOKEN` / `BENCH_FLEET_REF` 到 mcp 行，切默认走机器面。
3. 跑一次真回合：本体建设舰队的提案岗提交 → 知验台 `submitter_verdict=ok`、`submitted_by` 由
   凭据派生（不是自述）。**这是本 change 的验收点。**
4. ③ 的闸上产；① 另立 change。

回滚：把默认目标改回会话面（一个常量/一条 env），令牌可继续留在 Secret 里不生效。

## 风险

- **错归属变成「一致的错」**：令牌若被共享而无人发现，两支队都会以同一支的名义落提案，
  而 source 字符串**也会**被服务端强制成那支 —— 比自述更隐蔽。缓解：D5 的判据 1 是硬闸，
  且验收步骤 3 要求 `submitted_by` 能与源船队的 `fleet_id` 对上。
- **`BENCH_CONSUMER_TOKEN` 的退役**：切完若仍有调用方走会话面，删掉它会当场断；所以先保留、
  由 D5 的判据 2 记录「谁还在用会话面」，再单独退役。

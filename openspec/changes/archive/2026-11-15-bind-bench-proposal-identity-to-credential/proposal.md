## Why

**知验台早就提供了「凭据派生身份」的提案面，而壹座的客户端走的是「自己声明身份」的那道门。**

- 知验台机器面 `POST /api/v1/distribution/{domain}/proposals`（`src/web/routes/distribution.py:596`）：
  身份从 `X-Consumer-Token` 查出的登记行来（`_fleet_consumer` → `consumer["fleet_ref"]`），
  `source` 必须形如 `fleet:<自己的 ref>/<post>`（`submitters.may_submit_as_source`），
  `submitted_by` 由 source 派生、`authenticated_as=None` ⇒ 令牌**不可能**替别的舰队说话。
  2026-11-14 线上负证：无令牌 401（`缺少机器凭据：X-Consumer-Token 请求头`）；拿本体建设舰队的令牌
  冒充 `fleet:fleet_0000000000000000_deadbe` 得 **403**，报错原文就把「你自己的 ref」写了出来。
- 壹座侧 `lib/bench-proposal-client.js` 打的是**会话面** `POST /api/d/{domain}/proposals`，
  凭据是 `BENCH_CONSUMER_TOKEN`（`lbk_`，代表**人**），`source` 是请求体里的一句话。
  于是提案的 `submitted_by` 是**自述**、认证主体是**人**；`strict` 只核「这个 ref 登记过没有」。
  2026-11-14 我自己用 `fleet:probe` 在生产签出一张提案并写出内核单元，就是这个形态的直接后果
  （见 law-bench `add-fleet-execution-loop` 的治理补记）。

**为什么现在做**：§6.3 的登记已在 2026-11-14 指到**真正在跑的**那支舰队（`ontology-fleet-i28xac`，
id=3），`platform-secrets.BENCH_FLEET_TOKEN` 也已经换成它的令牌（复验机器面 200 且 `fleet_ref` 正确）。
也就是说「改用机器面」所需的东西已经就位，差的只是客户端那一行目标地址与请求头。

**为什么不能只改地址了事**：`BENCH_FLEET_TOKEN` 是**平台进程级**环境变量
（`dsh-profile.js` 的 `envRefs` 解析是 `scopedEnv?.[ref] ?? process.env[ref]`，而 `scopedEnv` 目前
只覆盖 `SEARCH_*`），而 `bench-proposal` 虽然列在 `SHARED_SATELLITE_SERVERS` 里，却被
`isShareableSatellite` 因「带 envRefs」跳过（`dsh-profile.js:1324` 的注释就是为这件事写的）——
所以**每个 dsh 都自 spawn 一份、吃同一枚令牌**。若此刻直接切机器面，第二支舰队一出现就会
**以第一支的名义落提案，且无声无息**：自述身份至少还能被 source 字符串看出来，凭据派生身份在
令牌被共享时会变成「一致的错」。所以本 change 把「切面」与「令牌作用域」绑成一件。

**今天的风险为什么还可控**：`docs/fleet-templates/staging/source-snapshot.json` 十份 pack 里
只有一份（`YT87-2Axuu49I123zVYyhA`，即本体建设舰队）声明了 `bench-proposal`。
但这是一次**快照**，不是判据——本 change 要把它变成可判的不变式。

## What Changes

- **提案改走机器面**：`lib/bench-proposal-client.js` 的目标改为
  `POST {BENCH_URL}/api/v1/distribution/{domain}/proposals`，请求头只发 `x-consumer-token`
  （值取 `BENCH_FLEET_TOKEN`）。**MUST NOT** 再发 `x-api-key` / `Authorization`：两套面不可互换，
  同时带两枚头会让「是谁」取决于服务端先看哪一个。
- **本地先判自称是否与令牌一致**（fail fast）：新增可选 `BENCH_FLEET_REF`；若 source 的
  `fleet:` 前缀与之不符，**在发请求之前**结构化拒绝。服务端也会 403，但本地拒绝能给出
  「你的 ref 是什么」，而不是等一趟往返。
- **令牌作用域**（本 change 的硬核，见 design D2）：三选一并落成判据——
  ① 给 `scopedEnv` 加 fleet 维（按该轮所属舰队派生令牌）；② 凭据随 pack 走（`config.env` 而非
  `envRefs`，另立卫生约束）；③ 承认「同一时刻只有一支舰队做 bench 活」并把该前提变成**可判的不变式**。
  **本次先落 ③ 的判据 + ① 的设计**，两者不互斥。
- **失败形状保持既有纪律**：404 仍读作「该面未上线」（`not_deployed`），缺 `BENCH_FLEET_TOKEN`
  是配置类错误且**零请求**，403/422 按原文透传 kind，幂等命中（`created=false`）与新增分开报。
- **非目标**：不动 `bench-ops` 四工具的接线（`add-bench-ops-tools` 仍在途，4.4 与 5.2 未收）；
  不改知验台任何代码（机器面已存在且有测试）；不做 `fleet:<ref>` 之外的任何身份扩展。

## Capabilities

### New Capabilities

- `bench-fleet-proposal-identity`: 舰队向知验台提交提案时「身份从哪来」的契约——凭据派生优先于
  请求体自述、令牌只能替自己的登记说话、单舰队前提必须是可判的不变式而不是注释、
  以及缺凭据/面未上线/自称不符三类失败的形状。

## Impact

- **代码（paas）**：`lib/bench-proposal-client.js`（目标地址、请求头集合、本地 fleet 前缀校验、
  `resolveConfig` 增 `BENCH_FLEET_REF`、`BENCH_FLEET_TOKEN`），`server/bench-proposal-mcp.js`
  （工具描述与错误文案）、`mcp.example.json`（envRefs 增 `BENCH_FLEET_TOKEN`/`BENCH_FLEET_REF`，
  保留 `BENCH_CONSUMER_TOKEN` 仅当仍有会话面调用方——没有就删掉，别留一条能代表人的后门），
  `scripts/test-bench-proposal-client.mjs`（头集合断言、自称不符零请求、404/403 分类）。
- **配置（fd-infra-deploy）**：生产 `all-services/prod/platform.yaml` 的 mcp.json 行增两个 ref；
  `platform-secrets` 的 `BENCH_FLEET_TOKEN` 已就位（2026-11-14）。
- **判据**：新增只读闸「声明 bench 提案面的 pack / 舰队是否唯一，或各自持自己的令牌」——
  这是把 D2 ③ 的前提从「我记得只有一支」变成「违反就红」。
- **既有行为**：本体建设舰队的提案岗提示词不变（它写 `fleet:<fleet_id>/<post>` 的形态正是机器面要的）；
  人（域负责人）在会话面确认/驳回的路径零变化。
- **风险**：切面后若令牌被共享而无人发现，错归属会变成「一致的错」。缓解：本地前缀校验 +
  单舰队不变式判据 + 首次切换时用一支**假 ref** 做负证（今已实测 403）。

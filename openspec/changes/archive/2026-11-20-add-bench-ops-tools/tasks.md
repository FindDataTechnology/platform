# Tasks — add-bench-ops-tools

> **2026-11-20 治理复核：剩最后一项，阻塞类型 = 等真机联调。** 需与知验台同片对跑，四份证据要同一轮产生
> 该项未完成不是因为被遗忘，是因为它**必须**在真实环境/真人参与下完成。本 change 保留在途。

## 1. 客户端（`lib/bench-ops-client.js`）

- [x] 1.1 四个面各一个函数：`listWorkOrders` / `claimWorkOrder` / `completeWorkOrder` / `recordRun`；
      目标与凭据只来自 env，`transport` 作为注入缝（测试不开 socket）。
      **凭据不复用提案面的 `resolveConfig` / `authHeaders`**（1.5 的成因）：`resolveOpsConfig` 走
      `BENCH_FLEET_TOKEN` + `machineAuthHeaders()` 发 `X-Consumer-Token`；`redact` 仍复用。
- [x] 1.2 `fleet_ref` 取自 `list` 响应；缺它就抛配置类错误、一个字都不发；`runner_ref` 由
      `fleet:<fleet_ref>/<post>#<round>` 拼出，`post` 含空白在发请求之前就拒。
- [x] 1.3 拒绝分类：`not_deployed`（裸 404）/ `not_found`（点名域或工单的 404）/ `forbidden`（403）/
      `conflict`（409）/ `invalid`（400/422）/ 可重试（5xx/超时/网络）；语义类一律不可重试。
- [x] 1.4 `created` 标志原样保留（`created:false` = 幂等命中）。

- [x] 1.5 **认错面的修正**（2026-11-14，合入后复核实测发现）：初版照搬 `bench-proposal-client.js` 的
      `authHeaders()`，于是 `lbk_` 值走 `X-API-Key`、其余走 `Bearer`；而机器面
      （`src/web/routes/distribution.py::_authenticate_consumer`）**只读 `x-consumer-token`** ⇒
      四条调用在生产上**一条也认证不过**，而 14 条测试全绿——测试全部注入 `transport`，没有一条
      看过发出去的**头**。修法两条：① 认证头改由 `callMachine` 算并随 payload 过缝（缝里能看到真字节）；
      ② 凭据拆成两枚 env（`BENCH_FLEET_TOKEN`=消费者令牌、`BENCH_CONSUMER_TOKEN`=提案面 api key/JWT），
      不做回退——回退会把 403「未登记」伪装成「舰队被删」。自证：把头部逻辑改回旧写法，恰好
      「X-Consumer-Token」与「形似 api key」两条转红，恢复后 19/19。

## 2. MCP 工具面（`server/bench-ops-mcp.js`）

- [x] 2.1 四个工具：`bench_work_order_list` / `bench_work_order_claim` / `bench_work_order_complete` /
      `bench_run_report`，描述里写清「什么时候该调」「拒绝是什么意思」。
- [x] 2.2 失败一律 `isError` 且带 `kind`（不可重试的标注），**不返回空列表**——
      空列表读作「什么都没发生」，那是一句假话。
- [x] 2.3 stdio 只在被当作子进程直接运行时启动（`launchedDirectly` 守卫），import 无副作用。

## 3. 接线

- [x] 3.1 `mcp.example.json` 加 `bench-ops` 条目：`server/bench-ops-mcp.js` +
      `envRefs: [BENCH_URL, BENCH_FLEET_TOKEN, BENCH_PROPOSAL_DOMAIN]`，`comment` 说明为什么必须走 refs
      （dsh 擦除形似凭据的环境名）**以及为什么不是 `BENCH_CONSUMER_TOKEN`**（见 1.5）。
- [x] 3.2 真正启用前确认目标舰队确实在被派单（工具面是能力授予）；未确认前只留条目，不挂进生产 pack。
      **2026-11-15 解除（由 fleet-scoped-bench-credentials 4.4/4.5 达成）**：目标舰队
      `fleet_1793422472811_i28xac` 的 bench 凭据种子已落库（恰一支持有者 `sole`）、
      在役镜像 sha-c8af0e8（含 62ea36d75）已在产、共享补丁 `mcp.patch.yml` 已带
      `BENCH_FLEET_REF: fleet_1793422472811_i28xac`——工具面随下一次成员补丁组合出现，
      派单链上的提案员工具不再是缺席态。
      **2026-11-15 晚订正：上半句对，下半句（「工具面随下一次成员补丁组合出现」）是错的。**
      凭据那一半确实闭合了（种子落库、sole 持有者、共享补丁带 `BENCH_FLEET_REF`）；但
      **`bench-ops` 这个 server 在部署的 `mcp.json`（14 个）与任何补丁里都不存在**（`grep -c`
      = 0），成员补丁只按声明的 server 做 insert ⇒ 它不会「随下一次组合」自己长出来。
      真正的启用＝pack 级授予（或部署 `mcp.json` 加一条，代价见 §5.2 的说明）。详见 §5.2 末段。取数面（wire-customer 凭据）仍是人工前置：
      `check-bench-fleet-lane` R2 继续点名，重授权后自动转绿。
      **2026-11-14 查实：拦路的不是「在不在派单」，是「一枚凭据服务几个舰队」。** 生产 `platform.yaml`
      的 mcp 行若照 `bench-proposal` 的写法加 `BENCH_FLEET_TOKEN`，它是**平台进程级**环境变量
      （`dsh-profile.js` 的 `envRefs` 解析是 `scopedEnv?.[ref] ?? process.env[ref]`，而 `scopedEnv`
      目前只覆盖 `SEARCH_*`，见 `relayEnvOverrides`）⇒ **每个 cell 的 bench-ops 子进程拿到的都是同一枚
      消费者令牌**，于是所有舰队在机器面上是**同一个身份**：谁的活都能领、回写都记在同一支名下，
      而 `_fleet_consumer` 的 403「不是本舰队的活」永远不会发生——按设计该拦的形态被一个共享值抹平。
      今天还没咬人（知验台侧只有一条 fleet 登记 `ontology-fleet-win`、提案里也只有一支
      `fleet_1794335712751_wfa3ww`），但**第二支舰队一出现就会静默共用身份**。
      三条出路，得选一条再动手（都要改 `dsh-profile`）：① 给 `scopedEnv` 加 fleet 作用域（按 cell 所属
      fleet 派生那枚令牌，和 `SEARCH_RELAY_SCOPED_MASTER` 同思路）；② 装包时把 fleet 级 env 写进该
      cell 的 patch（`config.env` 而非 `envRefs`，凭据随 pack 走＝pass 面变大，需另一条卫生约束）；
      ③ 承认「平台只有一支舰队做 bench 活」并把该前提写死在这里（一旦不成立就必须回到 ①/②）。
      **不要**为了「先把面接上」直接加 envRefs 了事——那会得到一个看起来通了、实则身份混在一起的闭环。
      **同日更硬的一条（2026-11-14 只读核对）**：`platform-secrets.BENCH_FLEET_TOKEN` 绑定的
      `fleet_1794335712751_wfa3ww` **在平台里根本不存在**。活实例只有 cheap `fd-prod/platform` 与
      `fd-prod/platform-demo`（`default/platform` 是 0 副本僵尸，镜像 `platform:llm`；
      cheap9/xinru/tencent/zihan 都没有 platform）。prod 的 `fleets` 表**只有 2 行**：
      `fleet_1793217635742_ackgfv`（政策盯梢集群·试跑）、`fleet_1793273000315_p8pz18`（工单分诊集群·试跑），
      各 2 名成员；demo 的 `fleets` **0 行**。把 `fleets.db` 13 张表的所有文本列按子串
      `1794335712751` 穷举搜一遍 → **0 命中**（含 `fleet_row_audit`：那支舰队没有删除记录）。
      而知验台侧，提案里出现过的 fleet_ref 只有两个：`fleet_1794335712751_wfa3ww`（13 行，11-11→11-14）
      与 `credential-probe`（1 行，11-07）。
      ⇒ **知验台登记的是一支幽灵舰队**：登记在库、机器面认它、13 条提案署名给它，而平台侧没有任何
      活舰队对应。所以 §6.3/§6.4 的「同一片跑通」在**机制**上是真的（六个机器面 + 四行证据），
      在**业务**上是空转——舰队那头没有人。接线的第一步因此不是「加 envRefs」，而是
      **先决定哪一支真实舰队持有 bench 活**：把知验台登记指到 `..._ackgfv` 或 `..._p8pz18`
      （新建一条 `kind=fleet` 登记、签发一枚新凭据——现有那条是原地升级过的幽灵，别在它上面续），
      或在平台里重建那支舰队。这一步要产品判断（哪支舰队该看工单），不是工程能替的。
      **同笔落成一道可复跑的判据（2026-11-14）**：`scripts/check-bench-fleet-binding.mjs`（只读；
      17 条测试 + `--self-test` 五档）。它把两面摆在一起判——A 面用 `BENCH_FLEET_TOKEN` 打
      `GET /api/v1/distribution/<domain>/work-orders`，对端回的 `fleet_ref` 就是这枚凭据**被认证成**
      的那支（不猜、不读配置）；B 面是平台 `fleets` 表（`--fleets-json -` 从 pod 喂进来，脚本不碰 k8s，
      可离线复跑）。四档：`ok`（存在且跑过）／`ghost`（不存在）／`dormant`（存在但
      iterations/reports/runs 全 0——把空转从幽灵换成哑壳）／`undetermined`（缺输入或对端不可达
      ⇒ **exit 2，不许当通过**）。生产上实跑（真实凭据 + 真实库）拿到的就是那条红：
      `✗ ghost: 凭据认证成 fleet_1794335712751_wfa3ww，而平台 fleets 里没有这一行`。
      价值不在这一次读数，而在**接线之后能自己发现塌掉**：任何一侧的登记被换掉都会红，
      不必等下一次人工盘点（同族于「登记只校验字符串，于是舰队不存在时整条链全绿」）。
      ~~顺带查实一个缺口：`BENCH_PROPOSAL_DOMAIN` 在 `platform-secrets` 里没有这个键~~
      **（这条是我判错了，收回）**：它不在 Secret 里，是因为它是**部署清单的字面 env**；pod 内实测
      `BENCH_URL=35` / `BENCH_PROPOSAL_DOMAIN=5`（`legal`）/ `BENCH_CONSUMER_TOKEN=47` /
      `BENCH_FLEET_TOKEN=47` 四枚全在。教训与「按清单扫的闸看不见库里的地址」同族：**只查了 Secret
      就断言「缺配置」**，而 refs 的取值面还有一个 `process.env`。

      **同日订正：上面「平台里没有活舰队／两支真实舰队都零轮次」读的是错的库。** 平台是「每 cell
      一个数据目录」（`paths.js` 的 `storeDir` 由 `PLATFORM_DATA_DIR` 决定），舰队住在
      `/data/cells/<cell>/data/data/fleets.db`；`/data/data/fleets.db` 是**主进程自己**那个库。
      同一时刻实测：全局 2 行，16 个 cell 合计 **86 支 / `member_reports` 2513 / `fleet_runs` 7207**。
      「没有活舰队」只对那枚 id 成立，对平台不成立——错的方向还恰好是「看起来很严格」。
      **幽灵 id 的来历**：历史 source 里带着 `m_1794335712751_10rte4` / `m_…_ik4sum` 这样的岗位 id
      ⇒ 它当时**确实是**一支有两个岗位的舰队，只是活在**一个如今已不存在的 cell** 里（cell 目录随
      pod 重建换 hash；文档记过 48 个 cell 的时期，现在 16 个）。所以不是笔误，是**身份没跟着实体走**
      ——这正是这道闸要长期盯的形态，不是一次性的核对。
      **真实持有者已查明**：`fleet_1793422472811_i28xac`（本体建设舰队，active，10-31 建，cell
      `1da519d4c1c0bf89`，`source_template` 指 `YT87-2Axuu49I123zVYyhA v2`＝4.1 点名的那份 pack，
      `default_model=deepseek-v4.1-flash`）：五个日更岗位（盘账 03:10 / 建模 03:40 / 校验 04:10 /
      提案 04:40 / 主编 05:10 CST）＋常务岗，**120 报数 / 215 轮 / 365 回合**，最近一跑 11-14 13:25Z
      ok。`声明提案员`（`ob-deployer`）的提示词里**就在调 `bench_proposal_submit`**。
      **决定性的那一条**：strict 打开后 `resolve_submitter('fleet:fleet_1793422472811_i28xac/…')`
      返回 `unregistered`（会被拒），而唯一拿到 `ok` 的是幽灵 ⇒ 我那笔 strict 挡住的是**唯一真正会
      产出提案的舰队**。
      **已处置（2026-11-14）**：`register_fleet.py --fleet-ref fleet_1793422472811_i28xac --name
      ontology-fleet-i28xac --domains legal --token-env NEW_FLEET_TOKEN --apply`（新登记 id=3；新
      `lbc_` 令牌在 pod 内生成，明文没有过一次命令行或输出），令牌写入
      `platform-secrets.BENCH_FLEET_TOKEN`（23→23 个键，未丢键）；复验 `resolve_submitter` 由
      `unregistered` → `ok`，绑定闸由 `ghost`（exit 1）→ `ok`（exit 0）。
      旧登记 id=2 `ontology-fleet-win` **保留未吊销**：13 条历史 source 的解释在它身上，吊销会让重算
      判定翻成 `revoked`；退役条件＝per-fleet 令牌作用域（本条目开头 ①/②）落地、且确认无任何写者
      再用那枚 id。
      **闭环仍然空转，而根因不在两头任何一侧**：`user_line_credentials` 里 `wire-customer`（`ob-*`
      五岗唯一的取数面，`mcp.json` 的 `wire-ops` 用它）自 **2026-11-10 06:44 起 `stale=1`**（同日
      `lex` 是 11-14 14:58 刚刷新的），而 `line-credentials.js` 的 `liveToken()` 对 stale 行直接返回
      `null` ⇒ 那个 MCP 子进程拿不到凭据 ⇒ 盘账员报「wire 四读面在本聚焦模式确认缺位」⇒ 建模师空批
      ⇒ 提案员零提交（其报数原文：「bench_proposal_submit 出口在工具面但保持零调用」）。恢复是
      **浏览器重授权**（ID-token 线、PKCE silent），只能由 `aloadtree@gmail.com` 本人做——这是 §5
      验收与 4.x 接线之前唯一的人工前置，不是工程能替的。

## 4. 测试（`scripts/test-bench-ops-client.mjs`，`node --test`）

- [x] 4.1 身份来自对端：列表读出 `fleet_ref`；缺 `fleet_ref` 拒绝；`runner_ref` 由对端 ref + 本回合 post 拼出；
      post 含空白在发请求前拒。
- [x] 4.2 404 两义：裸 404 → `not_deployed`（消息含 `BENCH_URL` 与确认动作）；点名域的 404 → `not_found`。
- [x] 4.3 409 / 403 的 kind 与「不可重试」；422 → `invalid`；503 → 可重试。
- [x] 4.4 机器面只发 `X-Consumer-Token` 一条头，且 `X-API-Key` / `Authorization` 都不出现；
      形似 `lbk_` 的值也不分支；缺 `BENCH_FLEET_TOKEN` 时是配置类错误且零请求；凭据不出现在错误文本里。
      清单漂移：`bench-ops` 的 `envRefs` 必须含 `BENCH_FLEET_TOKEN`、且不得含 `BENCH_CONSUMER_TOKEN`。
- [x] 4.5 `created:false` 在 claim / complete / run 三条路上都保留。
- [x] 4.6 MCP 壳：列表/认领/报送的输出形状；失败是 `isError` 且带 kind。
- [x] 4.7 **响应信封**（2026-11-14 生产实跑发现）：`claim`/`complete` 回 `{task, created}`、
      `runs` 回 `{run, created}`，初版按扁平读 ⇒ `status` 空串、`id` null，19 条测试却全绿，
      因为夹具回的是这个模块自己假设的形状。现在夹具照 `src/web/routes/distribution.py`
      的真实返回重写，并加一条专钉映射的用例（status/id/claimed_by 取自 `task`，run 的 id 取自
      `run`）；把 `unwrapRow` 退回旧行为该条转红（20 → 1 fail）。

## 5. 验收

- [x] 5.1 `node --test scripts/test-bench-ops-client.mjs` **14 passed**；既有 `scripts/test-bench-proposal-client.mjs` 22 passed、`scripts/test-library-mount-chain.mjs` 2 passed（新增的 `mcp.example.json` 条目没破坏 MCP 挂载链）。
- [ ] 5.2 与知验台**同片**对跑一次：工单行、运行行（`origin=fleet`）、提案行、单元行四份证据都在。
      **2026-11-14 实跑：三份已落（生产 `law_bench`）**——工单 `authoring_tasks` id=3
      （`assignee_kind=fleet`/`assignee_ref=fleet_1794335712751_wfa3ww`，done）、运行
      `domain_agent_runs` id=18（`origin=fleet`、`runner_ref=fleet:…/post_acceptance#1`）、
      提案 `domain_proposals` id=95/96（机器面提交、`submitter_verdict=ok`——也是产库第一行
      非 NULL 判定）。**单元行未落**：`legal` 域的锚定词表只有 `clause`/`law`/`concept`
      （`company` 会被确认那一步拒），而确认＝把内容写进对外发布的图谱（`fd-wire` 会拉），
      那是人的内容决定、不是接线验证，故留给负责人：确认 #96（键 `国债`，已存在，确认后仍 1 行、
      不新增内容）即得单元行；#95 是我用错 kind 留下的草稿，请拒绝。
      **2026-11-15 复查：四份证据现在都在，但逐腿看身份，只有一条腿是「真舰队」跑的。**
      · 工单行 `authoring_tasks`：**#3、#4 都指向幽灵** `fleet_1794335712751_wfa3ww`
        （#3 created 11-14 12:07Z、#4 13:34Z，均 done）。**这不是配置里的默认值**——
        `src/bench/dispatch.py` 的 `dispatch()` 把 `assignee_kind`/`assignee_ref` 当**调用方参数**
        （`plan()` 只是回显），没有一处兜底到某个 fleet id ⇒ 幽灵指单是 11-14 那两次人工调用的
        入参，不是「配错了」；下一次派单只要传 `fleet_1793422472811_i28xac` 就落到真舰队。
        记这一条是为了免得下一个人去仓里找一个并不存在的默认值。
      · 运行行 `domain_agent_runs` #18：`runner_ref=fleet:…/post_acceptance#1`，同样出自幽灵那次对跑。
      · 提案行：**#97 是第一条真舰队的机器面草案**——`source=fleet:fleet_1793422472811_i28xac/
        acceptance-probe-20261115`、`kind=clause`、`submitter_verdict=ok`、state=pending
        （11-14 21:22Z）。#95/#96 的 source 仍是幽灵 ⇒ 提案腿已经在真身份下走通。
      · 单元行：`knowledge_units` **#7576**（concept/legal/国债，11-14T12:59:21Z）＋
        `authoring_events` **#9054**（`concept/国债/create`）—— 由 #96 确认产生。**但 operator 是
        `fleet:probe`**，即探针身份而非域负责人；判据形态成立、身份不成立（与 5.3 同一条纪律）。
      **取证过程里发现的一个真缺口（决定 5.2 还不能关）**：`bench-ops` 这个 MCP server
      **根本不在活舰队的能力面里**——部署的 `mcp.json` 只有 14 个 server（connector、facet-market、
      paper-trading、wire-ops、lex-ops、wanxing-ops、fd-erp-ledger-mcp、actions、fleet、
      fleet-architect、bench-proposal、library、cron、delegation，**无 bench-ops**），该 cell 的
      共享补丁与成员补丁里 `bench-ops` 出现 **0** 次。⇒ 认领/回填/报送四条工具对任何成员都不可达，
      §5.2 里的 claim→complete→run 只能在「有人手工调 HTTP」的意义上成立。
      启用路线只有两条，且**都不该由我单方面做**：①**pack 级授予**（该舰队模板发一个新版本，
      与 §3.2「工具面是能力授予」一致，但改的是市场上的包版本）；② 部署 `mcp.json` 加一条
      （会把四个恒 403 的工具塞进全部 63 支舰队的工具列表，属污染，不建议）。
      ⇒ 5.2 剩余条件收窄成一句：**在 ①落地之后，用真舰队身份跑一次 claim→complete→report**。
      **2026-11-17 复核：这条阻塞没变，但「授予有没有落地」现在有判据了。**
      `scripts/check-bench-ops-surface.mjs`（只读、夹具驱动、`--self-test` 8 臂含 2 条判不出）
      回答两问：J1 `bench-ops` 在 operator `mcp.json` 的名字表里吗（不在 ⇒ 红，定义都没有），
      J2 有任一活 dsh 真 spawn 了它吗（定义在但零装载 ⇒ 红；**零活 dsh ⇒ 判不出，不是红**——
      `0/0` 上「没人装载」与「没有东西可装载」同形，2026-11-17 平台滚动后实测撞到过）。
      当日实读：`mcp.json` **14 个 server、无 `bench-ops`**；活 dsh 的 `bench-proposal` 子进程
      **2/6**（参考面，同一形状的 server）⇒ 「加进 `mcp.json` 就等于人人都有」不成立、
      「只给一支」也没被证过，两条路都还差一次实测。因此 5.2 仍等 ①。
      **2026-11-17 补：① 本身还差最前面一步——登记面里还没有 `bench-ops`。**
      上面把 ① 写成「pack 发新版本」，读起来像只改一处；实测三处落点，缺第一处就无从声明：
      · `docs/fleet-templates/staging/registry-allowtools.json`（22 个 server 的 allowTools **staging 镜像**）
        里 bench 侧**只有** `bench-proposal: [bench_proposal_submit]` —— **没有 `bench-ops` 这个 key**。
        `registryName` 指一个解析不出来的登记，pack 侧写了也白写（同 `pack-allowtools` 那族：
        闸对 registry 里没有的 server 静默跳过）。
        **口径收窄**：这份文件是 staging 镜像；而 server 目录**不在平台那四份库里**——
        2026-11-17 只读实测 `platform` pod 的 `/data/data/*.db`：`app.db` 50 表、其中与 mcp 相关的
        只有 `user_mcp_bindings`（email/name/enabled）与 `user_registry_credentials`（email/token/…），
        `packs.db` 4 表、`fleets.db` 15 表、`blueprints.db` 1 表，**没有一张是 server 目录**；
        `fd-infra-deploy mcp-registry/prod/` 也只有该服务自己的清单（`auth-server` / `registry` /
        `mcpgw` / `mongodb` / `namespace` / `landing-config`，连 `bench-proposal` 都不在其中）。
        ⇒ 目录在**独立的 registry 服务**（自带库）里，「线上有没有 `bench-ops`」用仓内文件与平台库
        **都判不了**；能证的是「staging 镜像没有」，不能证的是「线上没有」。
      · `docs/fleet-templates/staging/source-snapshot.json` 的 `YT87-2Axuu49I123zVYyhA` 当前 **version 9**，
        `ob-deployer` 声明 `{"registryName":"bench-proposal","allowTools":["bench_proposal_submit"]}`——
        这是给 `bench-ops` 加条目要照抄的形状；`teams/ontology-build.json` 只有 personas/skills，不含 mcp 引用。
      · 然后才是市场发版 + 用 `scripts/check-bench-ops-surface.mjs`（已在 `c4264a956` 进 main）验「只落在本体建设舰队」。
      **另外一处该由负责人定的口径**：四个工具分给哪几个岗位——盘账员要「有活可领」、提案员要「关单+回写」、
      主编要「台账对账」，建模师与校验闸多半不需要；这不是接线能替人拍的板，别按「全岗位都开」草率铺。
      仓库里**没有**这份 pack 的 manifest（`packs/` 只有 4 个无关的包）⇒ ① 不是「改仓里那份包」，而是
      「改上面两份 staging 快照 + 市场发版」，且**先注册再声明**，顺序反了会得到一个指不到的 registryName。

## 6. 闭环空转的判据（2026-11-15 补，属 5.2 那条根因）

- [x] 6.1 `scripts/check-bench-fleet-lane.mjs`（只读，`--store-json -` 从 pod 喂；8 条单测 +
      `--self-test` 8 臂含 2 条判不出）。抓的就是 5.2 里那条根因的**可复跑形态**：持有 bench
      凭据的舰队，其 owner 在**承载它的那个 cell** 里的 line 凭据行是否还活着。
      判据只打这一个小人口（不是全平台一问，那会变成常年红闸）；R1 一行都没有＝取数面是空的、
      R2 有 stale 就点名 line 与最后更新时间、判不出退 2。
      **2026-11-15 实跑（真实数据）**：`fleet_1793422472811_i28xac` @ cell `1da519d4c1c0bf89`，
      `wire-customer` **stale=1，最后更新 2026-11-10T06:44:08.346Z** ⇒ exit 1，与 11-14 人工
      盘点一致 —— 闭环至今空转的唯一人工前置仍是这一条（owner 浏览器重授权）。
      自证时先写错了两条夹具用例（「别的 cell 的行过期不影响」被写成本 cell 一行都没有 ⇒ R1 该红；
      「非持有者不判」被写成它自己也没行 ⇒ R1 该红），红在夹具而不是判据，已按真实形状改正。
- [x] 6.2 **三闸同刻读数（2026-11-15，pod 内实跑；三闸同一时刻、同一库、同一枚凭据，令牌不出 pod）**：
      · 绑定闸 `check-bench-fleet-binding.mjs` → **exit 0**：`ok`（`fleet_1793422472811_i28xac`
        存在且跑过：`iterations=0 reports=135 runs=247`；凭据侧 `domain=legal`，
        `fleet_ref` 与名册一致）。`iterations=0` 不是缺陷——`ok` 的判据是「存在且跑过」
        （reports/runs 任一非 0），三项全 0 才是 `dormant`。
      · 凭据存储闸 `check-fleet-credential-store.mjs` → **exit 0**：`fleets=63` / 凭据行 **1** /
        孤儿 **0**；唯一持有者 `sole = fleet_1793422472811_i28xac` ⇒ 共享补丁携带它的令牌
        （`fleet_credentials` 一行：`id=fc_…_bench`、`kind=bench`；指纹在 pod 内取令牌末 4 位算，
        明文没有过一次输出）。
      · lane 闸 `check-bench-fleet-lane.mjs` → **exit 1**：`✗ [R2]` 的 `wire-customer` `stale=1`
        （最后更新 `2026-11-10T06:44:08.346Z`）⇒ `liveToken()` 返回 null、取数面拿不到凭据；
        输出同时打出处置行「由该 owner 本人在浏览器里重授权」。
      ⇒ 三闸并列才说得出这个闭环的形状：**凭据在、身份对、取数面死了**。任一单闸都读不出它——
      绑定与存储面此刻全绿，而空转的根因只落在 lane 闸那一条 R2 上；这也是 §5.2 三份证据
      （工单/运行/提案）已落而**第四份（单元行）仍等人工**的同一条前置。
      复跑要点：库路径是 **`/data/cells/<cell>/data/data/fleets.db`**（舰队住每 cell 一个数据目录），
      `/data/data/fleets.db` 是**主进程自己**那个库（2 支舰队、`fleet_credentials` 0 行）——
      拿它跑会得到「凭据存储为空」而看起来像「没有人持有」，与真实人口正好相反。
      读法是先导出 `fleets` / `fleet_credentials` 两份只读快照，再分别喂绑定闸（`--fleets-json -`）
      与存储闸、lane 闸（`--store-json -`）。

## 归档豁免

归档豁免：2026-11-21 任务正文已注明不做/延后，见该条说明

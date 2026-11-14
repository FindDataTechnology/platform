## 1. 取证（已完成，2026-11-14）

- [x] 1.1 机器面存在且有身份约束：读 `src/web/routes/distribution.py:596` 的 `submit_proposal`
      （`_fleet_consumer` → `fleet_ref`、`may_submit_as_source`、`authenticated_as=None`）。
- [x] 1.2 线上负证（必拒路径，未落库）：无令牌 → 401 `缺少机器凭据：X-Consumer-Token 请求头`；
      令牌写别家 ref → 403 `source 必须形如 fleet:fleet_1793422472811_i28xac/<post>`。
- [x] 1.3 现状取证：`lib/bench-proposal-client.js` 打的是会话面 `/api/d/{domain}/proposals`，
      凭据 `BENCH_CONSUMER_TOKEN`（`lbk_`），`source` 取自请求体。
- [x] 1.4 令牌作用域取证：`dsh-profile.js` 的 `envRefs` 解析 = `scopedEnv?.[ref] ?? process.env[ref]`，
      `scopedEnv` 只覆盖 `SEARCH_*`；`bench-proposal` 在 `SHARED_SATELLITE_SERVERS` 里但因带 envRefs
      被 `isShareableSatellite` 跳过 ⇒ 每个 dsh 自 spawn 一份。
- [x] 1.5 声明面取证：`docs/fleet-templates/staging/source-snapshot.json` 10 份 pack 中**只有
      `YT87-2Axuu49I123zVYyhA`** 声明 `bench-proposal`（这是快照，不是判据 —— 见 5.x）。
- [x] 1.6 前置已就位：登记 `ontology-fleet-i28xac`（id=3，2026-11-14）、
      `platform-secrets.BENCH_FLEET_TOKEN` 已换为该舰队令牌、机器面复验 200 且 `fleet_ref` 正确。

## 2. 客户端切面

- [x] 2.1 `lib/bench-proposal-client.js` 增机器面目标（默认仍走会话面，切默认由 2.4 做），
      请求头只发 `x-consumer-token`；`authHeaders()` 按面分支，MUST NOT 两枚头同时发。
- [x] 2.2 `resolveConfig` 增 `BENCH_FLEET_TOKEN`、`BENCH_FLEET_REF`（后者可选）；缺失时报配置类
      错误且**零请求**，错误文本不得回显令牌。
- [x] 2.3 本地前缀校验：`source` 的 `fleet:` 段必须等于 `BENCH_FLEET_REF`；不符即拒、零请求、
      消息含正确 ref。不做自动纠偏。
- [ ] 2.4 默认切到机器面；会话面保留为显式开关（供尚未迁移的调用方与回滚）。
      **2026-11-15 状态：2.1-2.3 已落，默认仍是 `session`**（`BENCH_PROPOSAL_MODE` 缺省即 session），
      所以出片后线上行为与切换前逐字一致——原有 22 条客户测试零回归 + 新增 8 条机器面用例，共 30/30。
      `authHeaders(token, mode)` 与 `proposalsTarget(url, domain, mode)` 都按面分支；测试钉住「同时只发一枚头」。
      工具描述也随模式走：session 的 403 说「不是本域专家」，machine 的 403 说「source 不是本令牌的登记」——
      同一句写死会把机器面的岗位引去申请权限，而该改的是 source。

## 3. 配置与接线

- [x] 3.1 `mcp.example.json` 的 `bench-proposal` 条目：`envRefs` 增 `BENCH_FLEET_TOKEN`、
      `BENCH_FLEET_REF`；`BENCH_CONSUMER_TOKEN` 只在仍有会话面调用方时保留，并在 `comment` 里写明
      「它代表一个人」。
- [x] 3.2 生产 `fd-infra-deploy all-services/prod/platform.yaml` 的 mcp.json 行同批增这两项
      （`BENCH_FLEET_TOKEN` 来自 `platform-secrets`，`BENCH_FLEET_REF` 是字面值）。
      **2026-11-15 已上产（`fd-infra-deploy 4a91efb`，Argo `all-services-prod` 自动同步）**。
      `kubectl diff` 的真实改动只有两行 env + 一行 envRefs（其余是 Argo 跟踪标签噪声）。
      落位判据三样都看过：pod 内 `env | grep ^BENCH_` 五项齐全（`BENCH_FLEET_TOKEN` 解出
      `lbc_` 前缀的真值）／ConfigMap `platform-mcp-config` 的 `envRefs` 五项／
      **pod 内 `/app/mcp.json` 与 ConfigMap 逐字节相同**（sha256 `037a4cbe…`）——
      最后一条才是「投影真的进了子进程视野」，只看 ConfigMap 对象会把「更新了但没人读」
      读成已生效。`BENCH_PROPOSAL_MODE` **故意没给**（见下条），所以这一笔零行为变化：
      线上镜像 `sha-bb912d4` 里 `lib/bench-proposal-client.js` 还没有机器面代码
      （`grep -c x-consumer-token` = 0）。
- [x] 3.3 岗位提示词：把「`source` 用岗位身份行 `fleet:<fleet_id>/<post_id>`」补一句
      「**你的 `fleet_id` 就是 `BENCH_FLEET_REF`**，与令牌不符会被本地拒绝」——提示词里今天只有
      `{{fleetContext}}`，岗位不知道自己是谁。
      **2026-11-15 已落（`555a274fd`），落点是工具描述而不是只改 persona**：
      在役舰队的 persona 是建队时浇铸的、改不到，而岗位唯一会读的那段文字是
      `bench_proposal_submit` 的工具描述。所以 `server/bench-proposal-mcp.js` 在
      machine 档直接报出本进程的真前缀（`fleet:<BENCH_FLEET_REF>/<post_id>`）并写明
      「不符会在本地被拒、请求不发出」，403 的解释也带同一前缀；没配 `BENCH_FLEET_REF`
      时退成占位前缀并明说 `not set here`（不许编一个 ref——照抄错身份比不知道更坏）。
      session 档逐字不变。pack persona（`ob-deployer`）同步补一句，只影响此后从该 pack
      建的队。三例测试钉住三个方向（session 不被污染 / machine 报真 ref / machine 无 ref 退占位），
      随 `test:unit` 的 glob 进 CI。

## 4. 测试

- [x] 4.1 头集合：机器面只发 `x-consumer-token`，`x-api-key` / `Authorization` 均不出现；
      形似 `lbk_` 的值也不分支。
- [x] 4.2 缺 `BENCH_FLEET_TOKEN` → 配置类错误且传输层计数为 0；错误文本与日志均 grep 不到令牌明文。
- [x] 4.3 自称不符 → 本地拒绝且零请求，消息含 `BENCH_FLEET_REF` 与被拒 source。
- [x] 4.4 四类失败形状各一条（404/403/422/5xx），断言 kind 与 `retryable`。
- [x] 4.5 幂等：同 `external_key` 两次 → `created=true/false`，第二次不得改变计数语义。
      （这条由既有用例覆盖；本 change 未改幂等语义，改动只落在目标地址、请求头与自称校验。）

## 5. 判据（把「单舰队前提」变成闸）

- [x] 5.1 `paas/scripts/check-bench-proposal-declaration.mjs`（只读；EXIT 0/1/2）：
      判据一＝声明 `bench-proposal` 的 pack ≤ 1；判据二＝`BENCH_FLEET_TOKEN` 认证出的 `fleet_ref`
      与声明方所属舰队一致。判不出退 2。
      **2026-11-15 已落（`87baf0496`）**。J2 的归属链只有一条：`fleets.source_template` 的
      `{packId}` → 声明方 pack。线上三态实测（快照 10 份 pack / cell 库 39 支非归档舰队）：
      绿 `命中 0 / 判不出 0`（EXIT=0）／J1 红 `命中 1`（EXIT=1，人为给第二份 pack 加 `bench-proposal`
      后点名 `YT87-2Axuu49I123zVYyhA` 与 `LjTJZWqSr2AOX7WEFTVlpg`）／J2 红 `命中 1`（EXIT=1，
      注入别家 `fleet_ref=qap1vx`，消息点名属主是 `i28xac`）／舰队表路径不存在 `EXIT=2`。
      **J1 判不了「某份 pack 该不该挂这个面」**，只判「同时有几份挂」；J2 在声明方 pack 没有
      任何舰队行时降为判不出（舰队可能在别的 cell 库里，或那份 pack 只是模具从未建队）。
- [x] 5.2 `--self-test` 两臂：造第二份声明 ⇒ 判据一转红；令牌指向别家 ⇒ 判据二转红；
      读不到快照 ⇒ 退 2。绿路要有一条（指向真实的那一份）。
      **2026-11-15**：`--self-test` 八臂（绿／J2 红／J1 红／四条判不出／形状兼容），
      另有 `scripts/test-check-bench-proposal-declaration.mjs` 7 例随 `test:unit` 的
      `scripts/test-*.mjs` glob 自动进 CI。绿路不只 self-test 有：线上快照 + 真舰队表跑出 EXIT=0。
      两处坑已钉成用例：① 快照里 `mcpServers` 的元素是 `{registryName, allowTools}`，
      只认裸字符串会让十份 pack 全判「没声明」⇒ 闸永远绿，现在两形状等价有用例；
      ② 直给的 `packId` 列是裸 id 不是 JSON 文本，喂 `JSON.parse` 会抛 ⇒ 落进 J2 的「判不出」，
      与「这支舰队无关」逐字同形，现在分两条分支。

## 6. 上线与验收

- [ ] 6.1 出片并把 3.2 的配置 apply；pod 内确认四个 `BENCH_*` 都在（含新两项）。
- [ ] 6.2 **验收点**：本体建设舰队的提案岗跑一轮真回合，提案落到知验台且
      `submitter_verdict=ok`、`submitted_by` 由凭据派生（与本舰队 `fleet_id` 对得上）。
- [ ] 6.3 反例：用 `--domain` 指向一个不存在的域，确认 404/403 如实透传而非空成功。
- [ ] 6.4 回滚演练：把默认目标切回会话面一次，确认行为回到切换前。
- [ ] 6.5 `openspec validate bind-bench-proposal-identity-to-credential --strict` 绿；
      全量既有测试零回归。

## 7. 挂账

- [ ] 7.1 D2 ①（fleet 维 scopedEnv + 凭据表 + 轮换）另立 change，本 change 只交付 ③ 的判据。
- [ ] 7.2 `BENCH_CONSUMER_TOKEN` 的退役：等 5.1 的判据二跑出「没人用会话面」再删。
- [ ] 7.3 §6.4 治理层（`knowledge_units` id=7576 与 `operator='fleet:probe'`）由负责人裁定，
      与本 change 无关但同批验收。

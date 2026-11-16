# Tasks — add-fleet-bridge-endpoint-for-agent-runner

## 1. 选路（先定方案再动手）**结论见 `design.md`：选同实现双前缀 + 回合令牌身份；env 身份被否（共享 patch 会造成错误归属）。**

- [x] 1.1 量两条方案的代价：集群内 Service + 鉴权 + identity 注入 vs runner 原生客户端（复用 fleetReporter 通道）
- [x] 1.2 定 identity 通道：`X-Fleet-*` 由谁写、如何绑定到「这一轮」（cell 车道是成员私有 patch 的 header）
- [x] 1.3 定失败可见性：端点不可达时写什么、由谁告警（当前 `failOnStartupError:false` 会静默吞）

## 2. 实现

- [x] 2.1 端点/客户端落地，并让 runner 的 MCP 行（或原生调用）指向它　**已落**：`/api/runner-fleet/{fleets,architect}` 双前缀（`server.js`）、`server/auth.js` 的 `runnerFleetGate`（503/401/allow）、两个 MCP 子进程的 `FLEET_MCP_BRIDGE_PREFIX` + bearer、runner 侧 `agent-runner/fleet-bridge.js`（每 pod 一个卫星 host，探针通过才给 origin）与两处 `#withFleetBridge` 注入。验证=`scripts/test-runner-fleet-bridge.mjs` 10/10
- [x] 2.2 收窄与停用语义对齐 cell 车道（公开面裁内部编排面、显式停用优先）　**已落**：runner 挂载只注册 `FLEET_BRIDGE_PATHS` 这七个桥动词（其余 404，含建/改/暂停/批处理），architect 面 `readOnly:true` 只留 3 个 GET（draft/apply 404）；停用由两个 env 同时缺失即惰性（`state:"off"`，不写行）表达。验证=同套件「narrowing」两例 + 红证
- [x] 2.3 网关侧补齐：若走 `mcpUrlFor`，先让名字可解析并带鉴权（判据是带凭据 `initialize` 有协议结果，不是状态码）　**本方案不走 `mcpUrlFor`**：实测该网关只有 20 台数据面、无 fleet 面，故端点由 runner 自己的卫星 host 提供（`/<name>/mcp`，与 cell 车道同一实现）。此条不适用，非遗漏

## 3. 守卫

- [x] 3.1 单测：未声明这两个服务器的 pack，runner 回合仍拿到（含失败路径）　**已落**：`scripts/test-runner-fleet-bridge.mjs` 10 例（门三态、白名单、只读裁切、`turn_token` 穿前缀归类、rows 形状、两处组成点、boot 惰性/探针失败）
- [x] 3.2 证明能红：撤接线 ⇒ 3.1 失败　**已证**：本轮逐个撤四处（per-pod `#withFleetBridge`、bearer 比较、architect 的 `if (!readOnly)`）⇒ 对应用例全红（4 fail / 6 pass），还原后复跑 10/10
- [x] 3.3 端点缺失时的信号：断言留下可判失败而非静默　**已落**：探针失败 ⇒ 不给 origin（不写死行）+ `<homeRoot>/.fleet-bridge-status.json` 记 `state:"missing"`/原因；两例单测分别断言惰性与探针失败

## 4. 规格与实证

- [x] 4.1 `openspec validate add-fleet-bridge-endpoint-for-agent-runner --strict`　**绿**（含新增的 `auth` MODIFIED delta 与 `agent-fleet-report-lane` 四条 scenario）
- [x] 4.2 出片后：在 runner 上跑一轮原先缺桥的岗位，`report_status` 成功且 `fleet_list` 有返回
      **✅ 2026-11-15 01:25Z 端到端实测通过**（turn `8322`，session `cron-job_1794686209040_nfi2ga--r1794707700527`）：
      `fleet_list` 返回 **62 个舰队**的真实表格（本验证舰队 1 成员 / 0 待决 / 0 失败岗）；
      `report_status` 受理成功 —— 报告 `r_1794708368652_6xfmdl`、**`source:"self"`**（agent 经桥自己提交的，
      不是回合终态派生）、窗口重置于 `2026-11-15T02:16:08Z`；同回合 `detail.attribution =
      {source:"turn", fleetId, memberId}` 证明归因也走通了。
      **出片**：`sha-f6ca3a2`（源 `89716e54f` = 在役 `fecfbf198` + 坐标修复；ccr digest `sha256:8ec547ae`，
      relay 后 skopeo 实测）→ Argo Synced，四部署（platform / agent-runner-serving / agent-runner-c /
      platform-demo）全部 `sha-f6ca3a2` 且 rollout 完成。
      **中间那段最长的弯路（必须记住）**：桥 host 起来、`/fleet/mcp` 握手 200、rows 也在 patch 里，
      但每个 `mcp__fleet__*` 都回 `unknown satellite endpoint` —— 根因是行头 `x-fleet-bridge-base`
      填了**卫星 origin**，而子进程 `bridgeRequest()` 把它当**网关基址**拼 `${base}/fleets/report`
      ⇒ 请求回到卫星自己身上、路径不匹配 `/<name>/mcp`。修法 `b206600fa`（base = `<url>/api/runner-fleet`，
      缺 base 就不产行），红证=把 base 改回 origin ⇒ rows 用例与新加的「row 驱动」用例同时倒。
      这是「既有单测站在缺陷那边」的又一例：原 rows 用例把 `header === origin` 钉成了期望值，
      而三跳用例**手写** header 绕过了 rows，两者之间的缝正好放过它。
      **另一条同日实历（尚未出片）**：`4785a06da` 给 boot 探针加了后台重试 —— 一天内三次
      （11-14 20:21、11-15 00:43、00:55）runner 在平台滚动窗口内启动，单次探针打空 ⇒ `origin=null`
      ⇒ 该 pod 所有 home 都不写 fleet 行，而没有任何东西会重试；同一个 pod 几秒后手工发同一请求是 400
      （门活着）。所以「修代码 → 重启 → 又撞窗口」曾是死循环，判「桥坏了」之前先读
      `.fleet-bridge-status.json` 的 `state`/`reason`。
      **一条口径实证（不是缺陷）**：本轮 prompt 里没有【集群岗位身份】行，`turn_token` 为空仍被受理 ——
      runner 车道按回合归因（`detail.attribution.source === "turn"`），cell 车道那条 turn_token 通道不变。
      **（2026-11-15 04:0xZ 网关门已上产并实测开门）** bump `1d9e375`（五份清单 image=sha-65834b5）→
      Argo Synced/Succeeded，四部署 rollout 完成，同片闸 --live 全绿（含 R7 三条能力标记），
      在役基线 df5891d79 == 快照 HEAD（lineage ✓）。**AFTER 读数**：runner pod 内带真令牌打
      3100 `/api/runner-fleet/fleets` ⇒ `400 {"error":"x-fleet-owner is required"}`，
      逐字对照改前 `401 {"error":"Authentication required"}` —— 门活着（boot 时无 agent，
      发不出 owner），这正是 4.5 定的探针口径。
      **（2026-11-14 18:40–19:05 实测：做不到，且不是「还差一个 env」）** 出片已含实现（`sha-8897e9b`、
      `BUILD-INFO.baseCommit=d27299665`、pod 内四处符号全命中）、令牌已进 `platform-secrets`、platform 已滚（15s）
      ——带真令牌打线上 3100 仍 `401 {"error":"Authentication required"}`。
      **原因**：3100 由网关持有、`server.js` 是它的 cell 子进程；网关兜底 `resolveUser` 无身份即 401
      ⇒ 门做在 cell 上，runner 到不了。两臂对照：pod 内直连三个 cell 端口带同一令牌**全部 200 并各返回自己的舰队**
      ⇒ cell 门是好的。所以「再配一次 env」永远修不好这条，必须补 4.3/4.4。
      **另一条同日实测**：全 pod 17 份 `fleets.db` 里 `carrier='runner'` 只有 2 条（都在 cell
      `1da519d4c1c0bf89`、owner `aloadtree@gmail.com`），且两个舰队 state 都是 archived ⇒
      **今天没有任何活着的 runner 承载岗可以跑 4.2**，即使桥通了也验不了；4.5 同样要先真造一个活岗位。
      口径：`fleets.db` 按 cell 分库，所以「转给谁的 cell」问的就是 `fleets.owner_email`，而这个坐标只有那个 cell 自己知道。

- [x] 4.3 网关侧机器门：`/api/runner-fleet/*` 在 cell-proxy 兜底**之前**注册，`decide → 选 cell → proxyHttp`，
      带 `machineHeaders(req, SECRET)`；未配置 503 / 错令牌 401，与 cell 侧同一判定语义（两份挂载、一份契约）。
      **已落**（`gateway/runner-fleet-door.js` + `gateway/index.js` 的 `app.all(RUNNER_FLEET_PATH_RE, …)`，位置在
      `dispatchToCell` 兜底之前、bot-relay 之后）。判据：`scripts/test-runner-fleet-door.mjs` 12/12
      ——503/401/400/200 四态、owner 大小写不敏感、两个 owner 不落到同一台、**冷 cell 给 `null` 由 wire 去
      `registry.ensure`（绝不回落别人的 cell）**、路径正则收 `/api/runner-fleet` 与其子路径且不收相似前缀、
      以及三条接线钉（门在 catch-all 之前／门里真的调了判定函数／`machineHeaders` 剔 `x-forwarded-email` 但保留 bearer）。
      **转发为什么不注入身份**：cell 的 `runnerFleetGate` 拒绝任何带 `x-forwarded-email` 的请求——带 bearer 又带身份
      是「畸形」而不是「双重可信」。所以门只做机器认证，身份由 cell 自己的 `ctx.cellUserEmail` 定。

- [x] 4.4 选路的 owner 来源：`fleet_list` 的 `inputSchema` 是空对象（无 `turn_token`）⇒ 只读面无法用回合令牌反查，
      网关必须先知道「转给谁的 cell」。
      **已落，且比原设想更省**：卫星 host 早已把 row header 变成**每请求**的保留参数（`__fleetBridge`），
      所以 owner 走同一条路——row 带 `x-fleet-bridge-owner` → host 注入 `owner` → child 用
      `bridgeHeaders()` 统一出站成 `x-fleet-owner`（两个 child 一处实现，不各写一份）。
      来源只有一个：`inputRequestOwnerOf(descriptor, config)`（`deployer_email` → 部署级 env 兜底），与结构输入面同源。
      **共享 patch 的处理**：一条 patch 服务整包成员，所以只取「全体成员一致的 owner」；混合 owner 一律传 `""`
      ⇒ 门回 400 并留一行 warn（宁可报错，也不拿某一个人的名字替所有人签字——那是「借名」）。
      判据：`rows: the owner rides as a header…`、`rows: a shared pack patch names an owner only when every member agrees`、
      以及三跳实测里 `seen[0].owner === "owner-a@example.com"`（cell lane 仍 `null`，字节上与改动前一致）。
      **红证**：把 `bridgeHeaders` 里 owner 那一行改成 `false && …` ⇒ wiring 用例当场倒（14 pass / 1 fail），还原后 15/15。

- [x] 4.5 把 `scripts/test-runner-fleet-bridge.mjs` 扩到「经网关」这条真实路径的一半——**门这一侧已可测，端到端仍欠**：
      门用自己的契约套件覆盖（4.3），探针改成「400 owner-required = 门活着」并有 401/503/其他 400 三条反向判据
      （`boot: a bearer-valid but owner-less door counts as alive`、`probe: 401/503 仍然是失败`）。
      剩下的那一半（真 pod → 真网关 → 真 cell 的 `fleet_list` 非空）需要出片 + 一个活着的 runner 承载岗，
      与 4.2 是同一个阻塞条件。**✅ 2026-11-15 01:25Z 已完成**：同 4.2 那一轮，真 pod（`agent-runner-serving`
      新片 `sha-f6ca3a2`）→ 真网关门（`400 x-fleet-owner`，带 owner 时 200）→ 真 cell（`1da519d4c1c0bf89`）
      → `fleet_list` 返回 62 个舰队、`report_status` 落成 `source:"self"` 的报告。
      **补一条只有这一轮才看得见的接线判据**：产出的不是「工具存在」而是「平台收到了」——
      判据取 `reports` 里 `source === "self"` 那条 + 回合的 `detail.attribution.source === "turn"`，
      只看工具返回 200/ok 会把「行拼错了但主机没报错」当成通过（那正是 `x-fleet-bridge-base` 的阶段）。
      **验收还多一个前置（2026-11-15 00:40 实测）**：owner 只能来自 `descriptor.deployer_email`
      （`lib/agent-serving.js:373`，取自部署动作的授权上下文、且「该键出现前的旧条目保持原形状」），
      而两台在役 runner 的 `INPUT_REQUEST_OWNER_EMAIL` 兜底**都是空** ⇒ 11-01 那批旧部署没有 owner，
      桥接上去只会得到 400。所以「真造一个活岗位」不是可选项：**必须先在 runner 上新建一个 agent**
      （新部署才带 deployer_email），再用它起舰队，4.2 才有东西可验。

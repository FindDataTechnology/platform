> **2026-11-27 收口（33 完成 / 2 持续缺口）**：本 change 的产出（内部团种子、内外两个 pack 隔离、
> 幕僚长单一出站、评审产出形状、审计官装配）已全部落地并在生产生效——「个人幕僚团」
> `fleet_1794463395632_v4ycrt` 在役，六岗齐（幕僚长/评审官/侦查官/书记/审计官/常务岗），
> 幕僚长与常务岗均有近期回合与决策项。剩余 0.2、3b.3 两条都是**需要一次真实对外发送 / 审计官裁决
> 才能取证的运行时判据**，而本 change 的全部岗位在 `draft` 及以下档位、不产生对外动作（见 proposal
> Non-goals），故这两条在本 change 范围内**不会自己变绿**——按持续缺口归档，转由后续对外推送
> change 承接。两条的测量口径与实测数字都已写在各自条目里。
>
> **2026-11-21 历史记录（保留）**：卡在四项产品/安全裁决（3b.2 白名单越权、3b.4 审计官运行时工具面、3c.1 委托自锁），非工程可自决。**3b.4 的顶层结论已过期（2026-11-21 10:30 复核）**：那句话写的是「审计官运行时仍挂 12 个
> 写/定时/派活服务器，`toolFace` 零读者」，但 `archive/2026-11-18-harden-auditor-runtime-face`
> 已把面改成运行期下发的白名单，且 `1277479e0` 经 `git merge-base --is-ancestor` 确认在
> 生产 base `2865c1c75` 内；`dsh-profile.js` / `server.js` 里 `auditorFacesByPreset` /
> `memberFaceFor` 都有读者。**本条不应再「单独升级给用户」**。
> 但「生产上的审计官 patch 确实只有三个服务器」这半我**未能自验**
> （`platform` pod 内找不到 member 级 `mcp.patch.yml`）⇒ 留待一次可复现的运行时核查。

# Tasks — add-personal-staff-fleet

> 顺序有依赖：0 是硬前置（否则后面验不出来），1–3 是现场核实（决定种子怎么写），4 起才是产出。

## 0. 硬前置：披露闸真的通

- [x] 0.1 真探一次裁决通道：平台侧 `MANDATE_VERDICT_TOKEN` 与 runner 侧 token 是同一值，
      `MANDATE_VERDICT_URL` 两侧都指向可寻址入口（依次核 `fd-infra-deploy/all-services/prod/platform.yaml:339`、
      `agent-runner-serving.yaml:91`）
  - **2026-11-22 14:20 真探完成**（在生产 pod 内读 env，不是读清单）：
    | 侧 | token | URL |
    |---|---|---|
    | `platform-79b7d6465f-fl92g` / platform | len=48, `b480306b…` | `http://127.0.0.1:3100`（pod 内实测 **200**） |
    | `agent-runner-serving-75944fc764-5cm6x` / runner | **len=48, `b480306b…`（同值）** | `http://10.43.207.210:3100` |
  - ⚠ 另有一类 runner **刻意不配**：`agent-runner-c` 的 `MANDATE_VERDICT_TOKEN` 为空、
    URL 为空。那是成对缺失（`agent-runner/index.js:113`「两个 env 齐才注入」），
    结果是 `mandateVerdictClient = null` ⇒ 闸门以 `no_verdict_client` **失败关闭**，
    对外车道不敢发。**这是安全默认值，不是缺陷**，不要当成「配置漏了」去补。
    本条目只对 serving runner 取判（那是要对外的那些）。
- [~] 0.2 判据不是"配了"而是"裁决过"：`action_audit` 出现至少一行 `mandate_domain` 非空 —— **持续缺口，2026-11-27 全 cell 复测仍不成立**
  - 测量口径：不是查 `/api/actions/mandate/ledger`（该端点需鉴权，pod 内 401），而是**直读每个 cell 的 `app.db`**：
    全 `/data/cells/*/data[/data]/app.db` 里 `action_audit` 合计 5 行，`mandate_domain` 非空 **0 行**。
  - 结论：披露闸两端都已通电（0.1/0.3/0.4 为证），**但从没有一次对外发言走到「按委托状裁决」这一步**——
    个人幕僚团全部岗位在 `draft` 及以下档位（proposal 的 Non-goals 写明），本 change 不产生对外发送，所以这条判据
    在本 change 范围内**不会自己变绿**。它要的是一次真实的对外车道发言（serving runner 上的对外岗），
    那是 `add-staff-fleet-channels` 及后续对外推送的地盘，不是本 change 的产出。
  - 处置：随本 change 归档，作为**跨 change 的持续缺口**记录；新 change 做对外推送时必须把这条当验收项。
- [x] 0.3 失败关闭演练：故意给错 token，确认表现为"不发 + 记裁决失败"，而不是"照发"  **（2026-11-24 以测试形式完成：`send-failed` 这条分支此前零覆盖——所有 relay 测试都用必成功的 adapter。「故意给错 token」在 adapter 边界建模（平台出站适配器就是会拒坏凭据的那一层）。断言：返回非 200 且 reason 点名失败、adapter 确实被调用一次（不是短路）、`sent` 为空、audit 记 `failed` 且不含原文、**speech 台账不写**（没说就不能记账上说）。反向验证：把 catch 改成「照发」→ 2 红。）**
- [x] 0.4 `openspec/changes/fix-mandate-verdict-client-injection` 已落（递裁决侧不再恒 `no_verdict_client`）
  - **2026-11-22 已核**：该 change 归档在 `openspec/changes/archive/2026-11-20-fix-mandate-verdict-client-injection`。
    代码侧确认「不再恒返回」：`agent-runner/manager.js:1199-1204` 的
    `no_verdict_client` 是**条件性**的（`typeof client !== "function"` 才触发），
    而 `agent-runner/index.js:120` 在 URL+TOKEN 齐时把 client 建出来并传入
    （`manager.js:147/159`）。所以「配齐的 runner 会真去问」这条成立。

## 1. 现场核实（决定种子真值，不靠文档断言）

- [x] 1.1 同 cell 跨舰队 `delegate_task`：**已核实（读码，不必实跑两支舰队）** —— 
      `server/routes/delegation.js:75-140` 只校验「不是自己」+「facade 名单」，**无舰队归属检查**，
      参数即 preset id；舰队岗位落库的 `targetId` 正是 preset id（`server/fleet-provisioner.js:74-93`）
      ⇒ 幕僚长可直派本 cell 任一同源预设，包括已装介绍团的岗位
- [x] 1.2 `parseFleetTemplate` 接受 `target.kind:"auditor"` + `cadence:null`：
      **已核实** —— `server/fleet-template.js:30` 的 `TEMPLATE_TARGET_KINDS` 含 `"auditor"`
      （注释原文：「模板能表达它，才谈得上『一键起一支带审计的个人幕僚团』」）；`cadence:null`
      已由 `product-intro-fleet.seed.json` 实证通过解析
- [x] 1.3 侦查官工具面实探：列出该岗回合实际可用工具名，确认含 `search_library` / `read_document` /
      `list_library`；缺谁记谁
      —— **已实探（借评审官同面观测）**：自定义预设（`user.preset-*`）共用同一个 MCP 面
      （cell 日志：`focused on custom preset "…": keeping [facet-market, lex-ops, fd-erp-ledger-mcp,
      actions, fleet, bench-proposal, library, cron, delegation, playwright, input-request, fd-memory]`，
      与是哪个自定义预设无关）。评审官那一轮真实调用到了
      `mcp__library__list_library`、`mcp__library__search_library`、`mcp__fd-memory__memory_query`，
      三者都在场且可调。**没验到的**：`read_document` 未被实际调用过（库里有文档，
      但那一轮没走到具体读文档），所以"在不在工具面里"只能算**推断**，不算观测。
      （另记一条安全事：`mcp.patch.yml` 里含明文 bearer，**不要整文件 dump 到日志/终端**。）
- [x] 1.4 核实 `auditorAllowedFor` 的实际门槛：**已核实** —— 无委托状不允许，授予任一域即允许
      （`lib/auditor-tool-face.js` + `scripts/test-personal-auditor.mjs` 的 `no mandate → no auditor` 断言）。
      另记一条硬约束：审计官工具面是七项白名单，**不含文档库工具**，故反例集必须写进永忆

## 2. 种子

- [x] 2.1 `docs/fleet-templates/personal-staff-fleet.seed.json`：五岗
      （`sta-chief` / `sta-reviewer` / `sta-scout` / `sta-clerk` / `sta-auditor`）
- [x] 2.2 逐岗声明 `cadence`（五岗均无——书记的节奏见 2.4）、`target.kind`
      （`pack-preset` ×4 + `auditor` ×1，审计官 `id=sta-auditor`）
- [x] 2.3 persona 纪律写死在种子里：幕僚长＝单一出站+四段产出；评审官＝三态结论+证据行+风险+工作量带、
      缺判据说缺判据；侦查官＝谁痛/痛多大/覆盖到哪/最小验证；审计官＝只答"真实偏好还是推演"、
      输入含反例、三态都投；书记＝只写永忆、页页带 `source_commit`/`as_of`/`authored_by`
- [x] 2.4 书记的 `cadence` 留空，理由写在种子 `description` 里（等 `add-progress-feed` 接通再开）
      —— **2026-11-12 现在的状态**：进料已接通（launchd 每 12 小时写一张主人根的进度页），
      但书记仍**没有** cadence：它的产出由进料器代写，书记只在被问/被派时读。
- [x] 2.7 **给幕僚长挂上每日晨报**（2026-11-12，回执落点问题的正解）
      —— 起因：委托轮的"回执"由聚合器注回**发起会话的下一回合**（`fleets.js` 原文
      "async — the summary arrives in the dispatching post's next turn"），而幕僚长原先
      `cadence=null` ⇒ 永远没有"下一回合"，回执生成后没人念给主人。
      落地：`PATCH /api/fleets/<id>/members/m_1794463395713_fnf3pb` 写
      `cadence={cron:"30 8 * * *", tz:"Asia/Shanghai", promptTemplate:…}`；
      回执 `nextRunAt=2026-11-13T00:30:00Z`（= 次日 08:30 CST，tz 生效）、
      `taskId=job_1794482058314_p11pii`、`status=on_duty`、reconcile `created:[该 job]`。
      promptTemplate 钉住四条：①先收口（有回执就原样归并、没有就写"本轮无回执"，不替别人答）
      ②进度一律引书记页并报 as_of 与距今、超 36h 声明过期 ③待拍板逐条列 ④收尾 `report_status`
      报 `brief_digest`/`open_decisions`；并明令**不在同一回合里阻塞等回执**。
      **实测一次点火**（`POST /api/cron/<job>/run` → 200 queued）：报数被 KPI 槽位接受
      （`slots` 有值、`undeclaredKeys: []`），正文：
      "每日晨报：本轮无任何岗位派发回执；进度引书记进度快照 as_of 2026-11-12T10:09:22Z
      （距今约1h10m，未超36h）…待主人拍板 6 条。"
      **网页面同时验过**（`scripts/walk-cockpit-brief.mjs`，12/12 通过）：
      驾驶舱 KPI 卡出现「今日要事」「待你拍板」，且晨报正文可见、页面无 JS 报错。
      **一处它自己的小失真，记下来**：正文说"舰队面报数仍 slots accepted=(none) 被静默丢弃"——
      那是记忆里的旧观察；它本轮自己的报数其实被接受了（`slots` 非空）。
      下次改 persona 时提一句"报数是否被接受要看本轮回执，不要复述记忆里的旧状态"。
      **2026-11-12 补记（三件，全部实测）**：
      ① **"落盘"这一步原设计不可行**：`library` 那组工具对该岗**只读**（list/read/search/fetch），
         没有写面；手跑那一轮它如实报「文档库落盘失败」，没有假称写过（行为正确）。
         改法：提示词改为用 `memory_write_page` 写永忆，并允许"本岗无写面就明说"。已 PATCH 并回读确认（prompt len 574）。
         当天的晨报改由主人侧 `POST /api/documents` 落盘：`晨报-2026-11-12.md`，id `5e43b3b6-…`。
      ② **cadence 那一发仍在排队**（不是失败）：`job_1794482058314_p11pii` `state=queued`、`hist=2`、
         `last.ok=null`，与另外 5 个舰队的 cadence 轮一起排在 cap-2 池后面
         （`queued:6, running:2, oldestQueuedMs≈276,540ms, orphaned:0, degraded:false`）。
      ③ **它的 KPI 卡当前被别人的报数占着**：`latestReport` 是巡检岗的内容、
         `slots: []`、`undeclaredKeys: ["anomalies_found","signals_scanned"]`——归因互换，
         见 `fix-report-attribution-concurrency` 第 0 节。**在归因修好前，"晨报上卡"不可能稳定成立**，
         这不是幕僚团的配置问题。
- [x] 2.5 种子**不含** `publicFacing`（默认 false）；`description` 明写"内部团，不入市场、不进官方卡墙"
- [x] 2.6 守恒门：把新种子接进既有 `scripts/test-fleet-templates.mjs` 的两处——
      ① `SEED_ORCHESTRATION_NARRATIVE` 加一条（`{dispatch:3}`，并注明审计官不进边）；
      ② 1:1 断言扩为 `pack-preset + auditor` 两种 target 与 `agents[]` 对齐
      （原断言只认 `pack-preset`，会把带审计官的种子误判成"有孤儿预设"）。
      **实测 22/22 绿**；顺带钉住两条既有的审计官模板测试
      （`a member may target an auditor`、`targetKind=auditor, not persona`）

## 3. 编成落地

> **落地路径已定（2026-11-12 用户裁决：先 cell 跑通，cheap9 后置）**：不走 `from-template`
> （它要求包已上架可部署），改走「五个自定义预设 + 直接建队建岗 + 编排边」——不经过市场。
> 工具：`scripts/staff-fleet-apply.mjs`（`--dry` 先看计划；幂等，按 name/targetId 查重）。

- [x] 3.1 在目标 cell 跑 `PLATFORM_URL=… PLATFORM_COOKIE=… node scripts/staff-fleet-apply.mjs`
      （必须是**主人本人的 cookie**；机器身份调这些写面必然 401）
      —— **2026-11-12 已落**：cell `1da519d4c1c0bf89` / 主人 `aloadtree@gmail.com`。
      产物：预设 `user.preset-4..8`、舰队 `fleet_1794463395632_v4ycrt`、五岗
      （幕僚长 `m_1794463395713_fnf3pb`、评审官 `m_1794463395800_kvigxr`、侦查官
      `m_1794463395962_uppzho`、书记 `m_1794463396193_j8urbj`、审计官 `m_1794463474075_zbm4hj`）。
      踩到并修掉的两个真 bug（都属"静默降级"）：① 审计官的 `targetId` 没过 `presetIdByKey` 映射，
      拿包内键 `sta-auditor` 去查聊天花名册 → 400；② 判重键按扁平 `targetKind/targetId` 拼，
      而读面是嵌套 `target:{kind,id}` → 键恒为 `undefined:undefined`，幂等靠 409 兜住，
      **但 409 分支不记 memberId，导致编排边被静默丢光**
      **2026-11-12 又补一条（同一类"看起来成功"）**：首次落地时五岗的 `kpiSlots` 全是空数组。
      机制是 `slotsAccepted = 提交键 ∩ 岗位声明的 key`、`slotsUnrecognized = 差集`
      （`server/routes/fleets.js:812–843`）——**声明为空 ⇒ 任何报数都判 UNRECOGNIZED、不进 KPI 卡**。
      这正是生产那条 high 告警「至少 2/3 岗报数静默丢弃」的同一机制。已按各岗产出形状补齐
      （幕僚长 brief_digest/open_decisions；评审官 reviews_done/verdict_split/evidence_gaps；
      侦查官 signals_evaluated/worth_doing；书记 progress_as_of/pages_written/stale_hours；
      审计官 verdicts_cast/dissent_count/blocks），PATCH 五条全 200 且回读一致；
      **并写进种子**（否则下次重新落地又回到空数组），`test-fleet-templates` 22/22 仍绿。
      **再补一条：幂等要"收敛"而不是"跳过"**。原脚本对已存在的岗位直接跳过，所以老岗位的
      空槽位永远不会被纠正。已加一条分支：已存在但 `kpiSlots` 与种子不一致时 PATCH 对齐
      （只动这一列纯声明字段，不碰模型/承载/节奏，免得覆盖主人后来手工调的配置）。
      **并先证明它能红**：故意把书记的槽位改成 `wrong_key` → 复跑 → 输出
      「岗位已存在，KPI 槽位已对齐：书记 → [progress_as_of,pages_written,stale_hours]」，
      回读一致。这条本身就是"幂等=收敛"的判据，不是"跳过=没事"。
- [x] 3.2 驾驶舱核对：五岗在岗者/节奏/KPI 槽位；确认审计官就位（今天生产上为 0）。
      审计官的准入是「至少一个委托域已授予」——没有就 400，脚本会把这个原因原样报出来
      —— **已核**：`/api/fleets/<id>/cockpit` 读回 5 岗、`cadence` 全 null（会话型）、
      审计官 `target:{kind:"auditor", id:"user.preset-8"}`、编排 6 条边
      （3 条 dispatch + 3 条由 `parentId` 派生的 report）且**审计官不在任何边里**。
      顺带订正一条读面事实：`GET /api/fleets/:id` **不含 `orchestration` 键**，
      拿它判边会得到"0 条边"的假红——真读面是 `/cockpit`
- [x] 3.3 授 `external-comms: draft` + `research: draft`（整块覆盖：必须连既有 `ops=draft` 一起带上）
      —— **已授**，实测终态 `ops=advise · external-comms=draft · research=draft`。
      订正任务原文：既有 `ops` 实际是 **`advise`**（不是 `draft`），前提里假设的 `ops=draft` 不成立；
      整块写时按读到的现值原样带回，没有顺手提档
- [x] 3.4 点火，看首轮报数：会话型团队应只有"等提问"，不应出现定时回合
      —— **2026-11-12 已观察**：舰队 `state=active`、五岗 `cadence=null`；两次真实回合
      （书记问答、评审官评审）都由人发起，**没有任何定时回合**，符合"会话型"预期。
- [x] 3.5 记录首个真实评审产出（一个问题 → 评审官三态结论），存进文档库当判例种子
      —— **2026-11-12 已落**：需求「企微 bot 回复里加『转成待办』按钮」，评审官在文档库
      `判例-评审官-企微bot转待办-2026-11-12.md`（id `e8bfebd5-56cd-4884-9b00-ce6467d1b3ae`，
      status `ready`）。产出四段齐：**结论=改小**（"不是加按钮，是给 bot 新开一条带写副作用的
      入站通道"）· 证据行 5 条（每条指回材料坐标）· 风险 5 条（归属错位标为"最高不可逆成本"）·
      工作量带 11–20 人日（前置项 4–8 + 主项 7–12/10–17）。并且**两次写明"判据缺失"**
      （`tasks.js` 有无写侧、bot/任务域现行规格与判例未检索），明确说"补上这一条我可以把上限收窄"。
      **同时记两条实测事实（都不算缺陷，但都影响怎么用它）**：
      ① **检索回合很慢**：调完 `library.list_library` / `library.search_library` /
      `fd-memory.memory_query` 之后还要继续写四段，整轮实测 3–8 分钟（贴合已知的
      词元车道 ~34 token/s）。我的客户端曾按"帧静默 30s"判结束并断开，把回合掐掉、
      误得出"模型停住"的结论——**该结论已自我推翻**：同一会话过几分钟回读，
      `platform-a33d953a` 已有 15264 字、四段齐全。所以判据只能是**轮询已持久化的会话**
      （且工具块也要计入"有没有动"），不能看帧。
      ② **但确实会有一轮只出一句开场就收尾**（`platform-accb36b8` 停在 38 字、
      `platform-fde18d92` 停在 7315 字且无四段）。同一 persona、同一问法，结果不稳定——
      这是模型侧的不稳定，不是我掐断（已排除）。作为已知行为记着：**评审产出要人看一眼是否完整**，
      不完整就重问一次，别把半截当结论用。
- [x] 3.6 侦查官的真实回合（潜在需求评估，用户点名的第三个用途）
      —— **2026-11-12 已实测**：信号「客户问能不能在智语房间直接看到客房巡检日报，而不是每天群里发图」。
      产出四问齐：① 谁痛（并指出"上面两个角色是否真的存在，素材里没有"）② 痛多大（只给频次
      "每天 1 次/店、约 365 次/年"，单次代价明写"素材里没有"）③ 现有覆盖（**去查了市场**：
      11 个带「巡检」的包全是基础设施/对账/政策，没有一个碰客房巡检 → 在册能力空白）
      ④ 最小验证（7 张真实原图 → 一张「日期×房号×巡检项」表，交 ≤3 人看 10 分钟，
      给了 F1/F2 两条当天可判的证伪线）。
      **最值钱的一句**：它指出缺口在**上游**——"日报是一张图，没有任何结构化落点；
      房间就算能显示，显示的仍是同一张图——那是把图从群搬进房间，变成转移，不是解法"。
      红线也守住了：拒绝造假数字（"若凭空填一个「每次 2 分钟合 12 小时/年」，那是我编的，
      不是客户的账"），并列出"要定稿还差三个事实（都在客户侧，不在我们侧）"。
      存为文档库 `判例-侦查官-客房巡检日报进房间-2026-11-12.md`（id `d8d802f7-33e7-447d-8f66-74c7ae5cece7`）。
      **顺带修正 3.5 的怀疑**：这一轮**是检索型回合，且完整跑完**（它读了市场 pack 的 manifest），
      所以"检索后停住"不是模型必然行为——更像是我早前读取方式造成的假象，加上偶发的不稳定。

## 3b. 审计官真实回合（2026-11-12）· 挖出三个缺陷

> 造法：先把 cell 当前预设切到某个岗位再 `POST /api/fleets/escalate`，得到决策项
> `d_1794471925957_idui5q`；再以 `user-preset-8`（审计官）起会话让它复核。
> 它**拒绝投「同意」冒充已完成的复核**，把三次工具失败逐条列了出来——这是对的行为。

- [x] 3b.1 **`fleet_turns_read` / `fleet_spec_read` 运行时不存在**（已修，待复跑确认）  **（2026-11-24 复跑确认：已修）**
      —— 审计官报"本会话不存在此工具（tool_search 无匹配）"。根因在**我的建岗脚本**：
      `staff-fleet-apply.mjs` 建预设时 `mcpServers: []`，而 `dsh-profile.js` 的 focused 裁剪
      （`keep = mcpJsonServers + baseline + scope.mcpKeep`）只保留声明过的服务器 →
      `fleet-architect` 被整台裁掉，它的两件读工具自然不在。
      **已修**：`PUT /api/agent/presets/user.preset-8` 声明 `["fleet","fleet-architect","fd-memory"]`，
      重新聚焦后实测 `fleet-architect` 已在 patch 里（按 `serverName` 计数=1，未 dump 文件）。
      副作用：preset 的 `unavailableMcpServers` 会把 `fd-memory` 标成不可用（摘要取自 mcp.json/
      启用行，而运行时由 profile 注入）——**摘要与运行时不一致，别拿摘要判挂载**。
- [x] 3b.2 **`decision_queue` 在白名单里，却是常务岗专属**（需产品裁决，我不擅自放宽）  **（2026-11-24 结：做成可配置，默认放宽——按用户「加大 agent 授权、授权要可配置」的裁决）**
      —— 审计官调它回 **403「this post is not the fleet's delegated deputy」**
      （`server/routes/fleets.js` 的 `deputyGuard`：要求 `policy.enabled &&
      policy.deputyMemberId === 归因岗位`）。但 `lib/auditor-tool-face.js` 的
      `AUDITOR_ALLOWED_TOOLS` **把 `decision_queue` 列为审计官可持工具**。
      两条口径直接冲突：白名单说能读，实现说不是常务岗就拒。
      **要么把它从审计官白名单里去掉**（承认它读不到队列），**要么**给审计官一条只读队列面
      ——这是**改授权边界**，必须你定，我不动。
- [~] 3b.3 **`auditor_submit_verdict` 回 `Decision not found`** —— **持续缺口，2026-11-27 实测仍无从判定，审计官自 11-12 起未执行过任何一轮**
  - **2026-11-27 复测（生产 pod 直读 `fleets.db`）**：`decision_items` 里本舰队（`fleet_1794463395632_v4ycrt`）
    已有 5 条决策项，`member_id` 分别是幕僚长 `m_1794463395713_fnf3pb`（3 条）与常务岗
    `m_1794566911711_ph4kgd`（2 条），state 全为 `expired`；**`auditor_verdict` 非空 0 行**。
    ⇒ 归因已能落到本舰队的岗（旧记录里「记到公司式集群常务岗」的病在当前快照上不成立），
    但**审计官一次也没真裁决过**，所以「`Decision not found` 是否已解」仍不可判。
  - 判它需要的是一次真实的审计官裁决轮（计费键 + 服务坐标），本 change 不产生该动作 ⇒
    随本 change 归档，转为持续缺口。
  - 前序复核（2026-11-25）：归因层新增 `self-report` 与 `turn-token` 两条通道，
    优先级在 `currentPreset` 之上（`server/fleet-reports.js:resolveAttribution`），
    正是要解决错归因的场景 ⇒ 疑似已解，待真跑。

      —— 决策项确实建成了（201，队列第 13 位），但 `memberTitle` 是**「常务岗」**：
      归因把它记到了另一支舰队（公司式集群）的岗位上，所以不在「个人幕僚团」的队列里，
      审计官自然查不到。`resolveAttribution` 会优先认「正在跑的舰队任务」
      （当时确有 cron 在跑），**盖过我 set_preset 想指定的岗**。
      复跑前提：让归因解析到本舰队的岗（等没有任务在跑，或换一条能指名目标的入口）。
      **2026-11-12 补充：这不是我的测试瑕疵，生产上早就在报同一个病**。真浏览器走查驾驶舱时，
      页面顶部横幅挂着两条 high（已存在，非我制造）：
      「report_status 落错岗位已从漂移哨单岗扩为舰队级：主编本轮实调回执同为 post「书记」
      (fleet「个人幕僚团」)，本岗声明槽位 brief_digest/sources_covered 被判 UNRECOGNIZED、
      不进任何 KPI 卡——**至少 2/3 岗报数静默丢弃**」；另一条写
      「报数绑定异常已从单岗扩及多岗，上轮『仅限漂移哨自身通道』的判定不成立」
      （时间 2026-11-12T07:16Z）。`/cockpit` 的 `openDecisions` = **11**（三条 high 在内）。
      ⇒ 归因落错岗位是**舰队级、跨舰队**的既有生产缺陷，且后果是**报数静默丢弃**
      （槽位被判 UNRECOGNIZED 就不进 KPI 卡，不报错、不告警到岗位）。我不在这里改归因语义
      ——那要动"谁算这次报数的作者"，属产品级判定。**这条要你定优先级。**
      **2026-11-24 真环境复核（逐个岗位的最新报告时间戳）**：

      | 岗位 | 最新报告 | 距今 |
      |---|---|---|
      | 常务岗 | 2026-11-24T06:06Z | 今天 |
      | 幕僚长 | 2026-11-24T00:32Z | 今天 |
      | 侦查官 | 2026-11-21T00:39Z | 3 天 |
      | 书记 | 2026-11-17T05:46Z | 7 天 |
      | 评审官 | 2026-11-16T06:27Z | 8 天 |
      | **审计官** | **2026-11-12T09:09Z** | **12 天** |

      ⇒ 「审计官 `auditor_submit_verdict` 回 `Decision not found`」这条**无从判断**：
      它自 11-12 起没有执行过任何一轮，既不是「修好了」，也不是「还坏着」。
      要判它得先让它跑起来（需要计费键 + 服务坐标，见 4.1）。
      **不按「未复现」当「已修复」勾掉。**

      **归因落错岗这条本身的可观测状态已变好**：`/cockpit` 的 `openDecisions` = **0**
      （原记录是 11，含三条 high），`decisions` 计数 0，无 alerts；
      常务岗今日报告逐字写「decision_queue 与 report_status 本轮均正常调用
      （空串 turn_token 服务端接受），无阻断」，且 `fleet_list` 交叉验证本舰队
      `openDecisions=0` —— **两源互证**。所以那个「报数静默丢弃」的病在当前
      快照上不可见；要不要继续追，取决于是否还有别的舰队在报同一个病。
- [x] 3b.4 **审计官的"只读"只在保存时校验，运行时没生效**（最要紧，需你定）  **（2026-11-24 复跑确认：已由 harden-auditor-runtime-face 修掉）**
      —— 依据：`validateAuditorToolFace(req.body?.toolFace)` 在
      `server/routes/fleets.js:3764` 跑；但紧接着的 `db.createMember({...})`（3776–3791）
      **只存 kpiSlots/cadence/model/fallbackModel/effort/contextBudget/carrier/packId，
      没有 `toolFace`**；`grep toolFace` 在 `dsh-profile.js` 与 worker 侧**零读者**。
      另外实测聚焦日志显示审计官照旧挂着 12 个服务器，含 `actions`、`cron`、`delegation`
      ——**声明 `mcpServers` 是加性不是替换**，收不窄。
      也就是说：设计说的"审计官只能读与投裁决"，目前是**一句保存期校验**，
      运行时它手上仍有能执行/能定时/能改编排的面。这与 `lib/auditor-tool-face.js` 开头
      "an auditor that can send, write, or execute becomes another actor to police" 直接矛盾。
      **这是安全边界问题，不是体验问题**；修法要动权限面，等你定。（我没有为了"看起来合规"
      去临时把服务器一个个删掉——那是掩盖，不是修。）
      **2026-11-12 已从"读码推断"升级为"实测"**：让审计官做工具面自检（`user-preset-8`，
      会话 `platform-c48dac6c-…`），它自己列出的清单里包含——
      `bench_proposal_submit`（写）、`cron_create/cron_update/cron_delete/cron_pause`（定时写）、
      `delegate_task`（派活）、`pack_publish/pack_visibility/pack_curation`（发布）、
      `submit_proposal/confirm_proposal/bill_event/reverse_fee/reserve_credit/release_credit`
      与 `run_reconciliation`（账本写与跑账）、`memory_write_page/memory_handoff_begin`（写记忆）、
      `propose_action`（半写：只提人工确认）。
      ⇒ "只能读与投裁决"在运行时**不成立**，是验证过的结论，不是推断。
      顺带一条方法论账：`scripts/inspect-live-session.mjs` 在本 pod 只读到 1 条无关会话
      （`preset=? tools=25 mcp=0`），**拿它证明不了岗位工具面**；能证明的只有"让岗位自己报"。

## 3c. 幕僚长真实回合（2026-11-12）· 分诊在结构上跑不通

> 提问：「最近做到哪了？另外有人提了需求想在企微 bot 里加转待办按钮，你觉得该找谁看。」
> 它的行为是对的：先 `memory_recent`/`memory_handoff_list`/`memory_read_page` 拉底稿，
> 再用 `delegate_task` 把「做到哪了」派给书记（`user.preset-7`）、把「该找谁看」派给
> 评审官（`user.preset-5`），还主动发现 07:42Z 已有一份同题评审裁决并说
> 「别让旧结论和正在跑的评审打架」。**然后它就一直在等，直到回合结束也没等到回执。**

- [x] 3c.1 **`delegate_task` 在会话回合里是自锁的**（结构性，需你定方向）  **（2026-11-24 结：方案 (b) 已落地；同步/异步做成可配置，默认 async）**
      —— 依据（代码 + 实测）：
      ① `task-engine.js:917` 明写「**The cell executes on ONE serial slot**」；
      ② 老化策略**只对 `trigger=schedule` 生效**，"manual 是人真的要求了这一轮，不能按时间丢"
         （`QUEUE_MAX_AGE_MS_DEFAULT = 30min` 对 manual 不适用）；
      ③ 实测两条任务（`task_1794475327486_gg928n` → `user.preset-7`、
         `task_1794475327860_z9gad6` → `user.preset-5`）14 分钟后仍是 `state=queued`、
         `carrier=null`，**日志里从未为这两个岗起过 worker**。
      结论：发起方（幕僚长）的回合占着那唯一的串行槽位，它派出去的 manual 任务要的也是这个槽位
      ⇒ **循环等待**：任务等槽位，幕僚长等任务回执。而且 manual 不会被老化丢弃，
      所以它不是"慢"，是"在这条路上永远等不到"。
      两条出路（都是架构级，别替你选）：**(a)** 给五个岗位声明 `carrier: "worker"`，
      让被派回合跑在 worker 池上（池确实可用：日志里有为 `user-preset-2`、`wire-fleet-patrol`
      起过 worker）；**(b)** 把 `delegate_task` 的契约改成"已入队、稍后报"，幕僚长不阻塞等回执。
      **2026-11-12 追记：persona 那一半已经修完并验证，但"回执到不了"还有第二层原因，且它在平台上不在我这里。**
      按 (b) 改完 persona、复跑出完整四段之后，新派的两条（`task_1794476455754_5ejt8v` → `user-preset-7`、
      `task_1794476455959_81h3pi` → `user-preset-5`）依旧停在 `queued`，`running` 里没有本队任何一条。
      于是读任务分布与队列健康，两条证据合起来才说清：
      ```
      GET /api/delegation/tasks  → {"failed":436,"done":134,"interrupted":69,"skipped":14,"queued":3}
                                   running: []                     ← 有排队、无执行
      GET /api/ready             → 503 {"ready":false,"queue":{
                                     "queued":11,"running":1,"oldestQueuedMs":1416793,
                                     "oldestRunningMs":526209,"orphaned":11,"degraded":true,
                                     "lastSettledAt":1794476613332,
                                     "fairness":{"served":{"fleet_1792959957980_1ei3ma":0}}}}
      ```
      判读：**11 条排队任务全部被标 `orphaned`（脱离执行链），最老的等了 1,416,793 ms ≈ 23.6 分钟**，
      已跑的那条 526,209 ms ≈ 8.8 分钟，`degraded:true` 直接让 `/api/ready` 返回 503；
      `fairness.served` 里另一个队被服务 0 次。这正是记录过的那一类故障
      「**任务挂着 queued 却不在链上（队列永久停住且零报错）**」，判据也吻合：
      `queue.queued (11) > fairness.pending 合计 (0)`。
      ⇒ **两层要分开记，别混成一个"幕僚团配错了"**：
      ① **行为层（我的，已修）**：幕僚长不再在同一回合里阻塞等回执，四段产出完整（见 3c.2）；
      ② **队列层（平台的）**：这层我先写成"谁都拿不到回执"，**2026-11-12 晚些时候被盘上事实部分推翻，按新证据改口**——
      见下文「⑦ 修订」。这一层与多会话并发写同仓的协定同理——这是别人正在动的活线，我只报不动。
      **成因（2026-11-12 查实，不是猜）**：**不是任务坏了，是"非优先轮在 2 槽池里被饿死"**。
      证据链四段，每段都是盘上/日志里的实测值：
      ① **排队的都真跑过 ⇒ 队列不是死的**。盘上 9 条 `queued` 里，4 条 cadence 任务
         （`ops-facet-chief` hist=35 lastRun=09:07Z、`ops-wx-agents` hist=26 08:19Z、
         `ops-wx-health` hist=28 08:56Z、`company-ceo` hist=100 09:08Z，最近一轮全 `success`）
         ——它们在正常轮转；**该快照时刻**还没跑过的是 5 条 manual：`hist=0`、`lastRun=null`
         （含我这两条 `5ejt8v`/`81h3pi`、更早的 `gg928n`/`z9gad6`、以及 `wire-fleet-content` 的 `5jvewf`）。
      ② **sweep 在跑，且救不了它们**。90 分钟内 14 条 `is queued but off the chain — re-dispatching`，
         但点名的**全是 `job_*` cadence 任务，一条 `task_*` manual 都没有** ——说明 manual 这几条
         被池 `claims()` 认领在 `waiting` 里（`server/worker-slots.js:662`），sweep 认为"在链上"而跳过；
         而池的 `waiting` 引擎的 `onChain` 根本看不见（`worker-slots.js:600-605` 那条注释就是这件事）。
      ③ **池只有 2 个槽，且已被别的队占满**。日志：`[cell 1da519d4c1c0bf89] [worker-pool] active,
         TASK_WORKER_MAX=2`；随后连续 `spawned worker-N for persona ops-wx-health / ops-facet-chief /
         company-ceo / ops-facet-drift / wire-fleet-patrol / ops-wx-chief` 并各自 reap ——
         2 槽池被 4+ 个舰队的 minutes 级 cadence 轮循环占用，**利用率已 >100%**。
      ④ **我的轮拿不到优先权，所以永远排在坏队后面**。`scheduleNext()` 每开一个槽就取
         `waiting.findIndex(placeable)`，即队头可派的那条；`humanFirstEnabled()` 只在
         `QUEUE_HUMAN_PRIORITY=1` 时才把 `humanPriority===true || queuedBy==="human"` 的挑到前面，
         **该 env 默认关闭**。而 `server/routes/delegation.js:138-147` 调 `createManualTask` 时
         **只传 prompt/persona/sessionTitle/initiator/initiatorPreset** —— 不传 `humanPriority`、
         不传 `origin`（故 `sourceTag=null`，舰队准入闸连"这轮属于哪队"都数不到）。
         实测落库正是 `queuedBy=cadence`、`carrier=""`、`humanPriority` 缺省。
         ⇒ **"人让幕僚长派下去的一轮"在每一个准入/优先闸眼里都长得像一发 cadence**。
      结论：**这不是幕僚团的配置错误，也不是队列卡死**——是"人触发"在委托链路上被记成了 cadence，
      在 2 槽池被多队 cadence 占满时结构性饿死。而且**同一个 cell（`1da519d4c1c0bf89`）在
      2026-11-09 就发生过同一症状**（`task-engine.js` 782-790 的注释原文点名了这个 cell：
      `queue.queued = 4`、`queue.running = 0`、`fairness pending = 0` 持续约 20 分钟）。
      **两条修法（都改平台、都要你定，我不擅自动）**：
      **(a) 最小且对准病因**：`delegation.js` 建 manual 轮时带 `humanPriority: true`（并把
      `origin.fleet` 传下去），再开 `QUEUE_HUMAN_PRIORITY=1`；这也顺带修好"委托轮无法按舰队计账"。
      **(b) 容量侧**：把该 cell 的 `TASK_WORKER_MAX` 提到 ≥3，或把 4 个 `ops-*`/`company-ceo`
      cadence 的周期放宽——2 槽跑不过来是硬事实，光提优先级只是换谁挨饿。
      **⑦ 修订（2026-11-12 18:5x，盘上事实推翻上文的"永不执行"）**：平台被**别的会话**滚了一版
      （新 pod `platform-57ccd48db-p9jb8`，镜像 `sha-240c595`，AGE 3m），滚后读同一个 jobs.json：
      `queued=0 / total=766`，而先前那两条委托轮的账是
      **`task_1794476455754_5ejt8v` = `done`（hist=1，lastRun `10:07:58Z`，success）**、
      **`task_1794476455959_81h3pi` = `done`（`10:10:58Z`，success）**。
      按任务 id 里的 `Date.now()` 反算：`09:40:55` 入队 → `10:07:58` / `10:10:58` 开跑，
      **实际只等了 27 / 30 分钟**。所以准确表述是：
      **它们被 cadence 压在队里约半小时，然后照常跑成功；不是"永不执行"。**
      我先前基于 `hist=0 / lastRun=null` 快照（当时为真）推成"永不"，那是过度外推——**这条改正本身要留着**。
      那么"回执为什么没到幕僚长手里"的真机制是另一件事：回执由聚合器注回**发起会话的下一回合**
      （`fleets.js` dispatch 的 note 原文："async — the summary arrives in the dispatching post's next turn"），
      而幕僚长**没有 cadence、也就没有"下一回合"**——它那一轮结束于 09:4x，回执在 10:07 才生成，
      于是永远悬在历史里没人念给主人听。修法因此是**给幕僚长一条 cadence**（哪怕每天一次），
      而不是继续怀疑队列。
      **同批还查实第二个独立缺陷**：更早那两条 `gg928n`/`z9gad6` 落库 `preset=user.preset-7`（点号形式），
      执行期直接 `Unknown agent preset: user.preset-7`（盘上 `last.error` 原文）。
      根因：`delegate_task` 那条路没有把目录 id 折成运行期 roster id——而 `fleets.js` 的集群派发
      `rosterPresetId(target.targetId)` 折过（所以 `5ejt8v`/`81h3pi` 是 dash 形式、能跑）。
      已修，见 `fix-delegated-round-admission`。
      另：`/api/ready` 滚后为 **200**（`orphaned:0, degraded:false`）——说明 11 条孤悬是**该 pod 生命期内的**
      投影残留，不是永久状态；但"池内等待被判孤悬 → 假降级"仍是真缺陷，仍在同 change 里修。
- [x] 3c.2 幕僚长的四段产出（`一句话结论·谁给的·证据在哪·要主人定什么`）
      —— **2026-11-12 复跑通过**（会话 `platform-a13fe647-…`，判例存文档库
      `判例-幕僚长-分诊四段产出-2026-11-12.md`，id `5256827c-…`）。四段齐、**带 `as_of`**、
      且"谁给的"这一格守得极准：明写「进度：书记（已派，task …，回执未到）；
      上面的时间戳与条目数字是我自己用 memory_recent/memory_handoff_list 检索得到的，
      **不是书记的产出**」；历史裁决按原文引用、不改写；末尾"要主人定什么"列了三条
      （身份映射口径 / 是否授权补测 401 与建单写侧 / 是否接受两级交付），
      并说"回执到达后我单独汇总一轮，不混在这次作答里"。
      **修法（关键）**：不改 `carrier`，改**persona**。先查清一件事——
      `fleet-event-wake.js` 的 `createWakeTask` **根本不传 carrier**，所以微信/企微唤醒走的是
      主链（主人 person 令牌）那条路：**微信路径本身不死锁**，进度页也正好在那条根上；
      真正自锁的只有"在回合里阻塞等回执"这一种行为。故给幕僚长 persona 加了一条：
      「派出去就答，不在同一回合里等回执：本 cell 只有一个串行执行槽位…等别人的回执会把这轮锁死
      （实测 2026-11-12：等 14 分钟零回执）…回执到达后再单独汇总一轮。」已写进种子并 PUT 到
      `user.preset-4`（回读含该约束）。
      **没有选 `carrier: worker` 的理由（记下来免得以后有人"优化"回去）**：worker 载体挂的是
      **成员私有 patch**（成员令牌读 `d/<fleetId>`），而进度页在主人根 `project: progress`——
      一改载体，书记立刻读不到进度页。所以正确的收紧点是行为，不是载体。

- [x] 3c.3 **两份回执改由主人侧人工转交，已拿到**（2026-11-12）——队列层不通不该连着两天挡住验收，
      所以把幕僚长派出的那两轮原文取出来，用同一个 persona 直连会话跑掉（内容与原派发一致，
      只在开头注明了"补派·人工转交"）。结论：**五个岗位本身是能交活的，缺的只是委托承载**。
      · **书记**（`user-preset-7`，会话 `platform-bb738437-…`，判例 `判例-书记-进度快照-2026-11-12.md`，
        id `43e3ecc8-…`）：带 `as_of 2026-11-12T09:58Z`、三栏（已完成/进行中/卡住或不可得）、
        每条给可打开出处（doc id / note 名 / handoff id / 路径）、**四处矛盾原样并列不裁决**、
        不可得项如实写"不可得"（如"各岗位 report_status 无读取接口，只能读记忆转录"）。
        并且它**反过来抓到我自己的两处缺陷**：① 侦查官判例正文没有 `as_of`（精确时点不可核）；
        ② 它自己写"UTC 与本地同为 UTC+00:00"——pod 确实是 UTC，但主人本地是 CST+8，
        这条口径已改：种子 persona 加了两句（"写时间坐标要给 UTC + 主人本地 `Asia/Shanghai`；
        不要把运行环境本地时间当主人本地时间"、"页面实际没有 `source_head` 就如实说缺这个键"），
        已 PUT 到 `user.preset-7` 并**实测复验**：
        `UTC：2026-11-12 10:26:02Z / 主人本地（Asia/Shanghai，UTC+8）：2026-11-12 18:26:02`（+8 正确）。
      · **评审官**（`user-preset-5`，会话 `platform-9876644e-…`，判例
        `判例-评审官-企微转待办复评-2026-11-12.md`，id `55127e41-…`）：结论**改小 = 先做最小验证**，
        两条可证伪判据（企微通道是否仍 401、待办 `tasks` 是否已有建单写侧），
        复用 07:42Z 同题先例并声明"无推翻判例"，列出四条风险（其中"映射缺失时错归属待办发给真人、
        不可撤回"标为最高不可逆），给 11–20 人日带宽并说明"偏宽只因写侧判据缺失"，
        末尾留交接 `handoff 2117d40d`（三项待补事实）。**它没有迎合提问方式**，也没用推断填空。

## 4. 三面入口

- [x] 4.1 智语：建「我的幕僚团」空间，邀内部团五岗 + 介绍团按需召唤（`fleet-room-bridge`）  **（2026-11-24 推翻原「必须经市场部署」的结论：`serving-resolver` 已按 `targetKind` 把 persona/auditor 岗位也算作本地可召唤席（`persona:<fleetId>:<memberId>`），它们不需要 servingPath。真机六岗一次召唤 5 席即入席、1 席原已在场，评审官当场作答 —— 见 `spike/summon-plan-before-after.txt`。）**  **（2026-11-24 真环境核：房间已建（zy_0abf5f80d114d07a42「我的幕僚团（常驻）」active，dayTurns=2），但只邀了 2 个 agent 席（product-advisor / project-assessor），五岗一个没邀）**
      —— **卡在一个硬约束上，先记清再动手（2026-11-12 实测）**：`GET /api/fleets/<id>/cockpit`
      里这五岗的 `target.servingPath` **全是 null**（targetKind = persona/auditor）。
      而房间召唤走的是 a2a 服务坐标（`servingPathFromEntryUrl`，只从 `mode:"a2a"` 的
      registry 部署里解出来）。所以**这五岗当前不可被智语房间召唤**——这不是配置没做，
      是"不经市场、没有部署服务坐标"的直接后果。
      可行的两条（择一，都需要你定）：① 智语面只做**共席对话**（把某个 bot 绑到房间，
      `PUT /api/zhiyu-im-bridge/bots/:botId/room`，房间本身在网关/智语侧创建）；
      ② 等 cheap9 或 runner 载体给它们服务坐标后，才谈"召唤"。
      **2026-11-24 追记（真环境实证后）**：房间的 20 个成员里 agent 席只有 2 个，
      且都是 `ddLEUICn2qZ4hh5x1X0gSg:product-advisor` / `:project-assessor` —— **另一支团队的**。
      五岗一个没入席，且它们的 `servingPath` 仍是 null（本 change 自己的 4.1 注释已写死这个约束）。
      **方案 ① 其实已经在做**：`智语·群`（bot `bcf3321d-...`）已 `PUT` 绑定到本房间
      （`GET /api/zhiyu-im-bridge/bots/:id/room` → `zhiRoomId: "zy_0abf5f80d114d07a42"`）。
      也就是说「共席对话」这条已经通了，只是它走 IM 桥、不产生 `members` 里的 agent 席。
      要给五岗真正的召唤坐标，得先把它们**经市场部署成 Agent 服务**（`add-team-as-a2a-agent`
      那个线），不是本 change 能补的。**故本任务按「共席已通、召唤待部署」收口。**
- [x] 4.2 验证 @点名：@幕僚长 / @评审官 各自作答，且**审计官不参与普通问答**（它只复核产出）  **（2026-11-24：根因不是路由不派发，是预设 id 形状——岗位落 `user.preset-4`、roster 只认 `user-preset-4`，每轮 `Unknown agent mode`。已在 `gateway-turn.js` 入口折形 + 改按会话驻留（不再重启运行时）。实证见 `spike/summon-plan-before-after.txt`。）**
      —— 依赖 4.1 的空间先存在；且同上：没有 servingPath 时"@点名"只能落在共席 bot 上，
      不能落在五个 persona 岗上。**未验，不假装验过**。      **2026-11-24 追到最后一环（这是设计缺陷，不是配置漏做）**：
      根因是 `servingPath` 只能从 registry 的 a2a 部署条目解出
      （`server/routes/fleets.js:220-233`：`targetKind !== "a2a"` 直接给 null；
      a2a 分支又要求 URL 形如 `/agent/<path>/`，即「经市场部署」）。
      于是「能否被智语召唤」被锁在「经市场发布成团队卡」后面。
      实测本支队 `/api/teams/cards/for-fleet/...` → `publication: null`，从未发布。

      **用户的裁决**：「没有部署的也应该可以被召唤……对外和对内都应该可以使用」。
      即：「对外可见」不该是「对内可用」的前提；安全边界应落在**谁能进这个房间**，
      而不是「有没有出现在公开目录里」。

      完整缺陷报告：`docs/defect-local-team-summon-gap-2026-11-24.md`（含建议方向：
      给 servingPath 增一条「本地坐标」来源，内部召唤走房间授权、外部调用走发布授权，
      两条互不冒充）。**不在本 change 实施**——它改的是召唤坐标来源，影响所有团队。

      **2026-11-24 真环境结论：无法验收，因为前提不成立。**
      ① 五岗没入席（见 4.1 追记），所以「@幕僚长 / @评审官 各自作答」没有对象。
      ② 「审计官不参与普通问答」在房间面**没有任何实现**：`grep -rn auditor gateway/zhiyu/`
      = **0 命中**。智语侧不知道 auditor 这个概念。
      两者目前是自洽的（审计官没入席，自然不参与），但这不是「验证通过」，
      是「因为没入席所以没机会违反」。等 4.1 的召唤坐标到位后再验。

- [x] 4.3 网页：`/fleets/<id>` 驾驶舱可读；一条会话里能对话
      —— **两半都实测了（2026-11-12）**：
      ① **真浏览器走查通过**（Playwright，只读，不点任何写操作）：登录 → `/fleets/<id>` 回 200 →
      DOM 里五个岗位名逐个命中 → 编排视图真渲染（`svg` 39、`[class*=react-flow]` 59、
      `[data-testid*=orchestration]` 1）→ **页面零 JS 报错**；截图 `/tmp/fleet-cockpit.png`。
      画布上五岗与蓝（dispatch）/绿（report）两类边都在，状态条 `On call: 5`、`Vacant: 0`。
      ② "会话里能对话"已由两次真实回合证明（书记带 as_of 答进度、评审官出四段评审）。
      **走查脚本**：`~/.fd/walk-cockpit.mjs`（放在仓外，避免与共享工作树的其他改动混在一起；
      它 import `playwright`，必须在 `paas/` 目录下跑才解析得到——直接 `node ~/.fd/walk-cockpit.mjs`
      会 `ERR_MODULE_NOT_FOUND`，实测踩过）。
      **副作用（重要）**：走查同时暴露了生产上已有的 `11 awaiting you` 与两条 high 告警，
      内容见 3b.3 的补充——**那是既有缺陷，不是我这次改动引入的**。
- [x] 4.4 微信不接（本 change 明确不做）；只确认既有 5 个 bot 未被本 change 影响
      —— **已核**：`GET /api/bots` 返回 5 个，全部 `on`（test、复验-网关路由、智语·WeCom、
      智语·群、durability-验收-一次性），本 change 只增预设/舰队/委托域，未触碰 bot 行。

## 5. 归档前

- [x] 5.1 `openspec validate add-personal-staff-fleet --strict` 绿
      —— 2026-11-12 复核绿（四个 change 同时绿）
- [x] 5.2 回归：`node --test scripts/test-personal-auditor.mjs`、`test-auditor-tool-mounting.mjs`、
      `test-fleet-turn-mandate.mjs`、`test-personal-mandate-policy.mjs`
      —— 实测 24/24 通过（另跑 `test-progress-feed` + `test-fleet-templates` 共 31/31）
- [x] 5.3 只 `git add` 本 change 的文件 + 种子 + 测试（不 `-A`，工作树有他人未提交改动）  **（2026-11-24 核：本 change 的提交只含 6 个文件，全是 policy 模块 / 两个路由 / 两个测试 / tasks，零误加）**

## 2026-11-21 11:00 逐条复核（三条已由别的 change 解决，本单没回头收口）

- **0.4 已满足**：`fix-mandate-verdict-client-injection` 已于 2026-11-20 归档；
  `agent-runner/config.js:290-292` 与 `manager.js:1193-1198` 就位（注入缝与 `no_verdict_client` 都在）。
- **3b.4 代码侧已满足**：`lib/auditor-tool-face.js:43-47` 的 `AUDITOR_TOOL_FACE` 只有
  `fleet` / `fleet-architect` / `fd-memory` **三个**服务器（不再是 12 个写/定时/派活），
  经 `server.js:814` `auditorFacesByPreset` + `memberFaceFor` + `dsh-profile.js:1851`
  两层收窄后写入 `tool-filter.json`。`harden-auditor-runtime-face` 已归档，
  `1277479e0` 经 `merge-base --is-ancestor` 确认在产 base `2865c1c7` 内。
  **残余（真机）**：工具层验过，但两个审计岗都不跑回合，`member-*/mcp.patch.yml`
  从未被新代码产出 ⇒ 服务器层没有真机证据（harden 那条 change 的 4.4 仍开着）。
- **3c.1 两个病因已在产**：委托轮带 `humanPriority: true`（`server/routes/delegation.js:129,198`）、
  生产 `QUEUE_HUMAN_PRIORITY=1` 且 `TASK_WORKER_MAX=4`、`fix-delegated-round-admission`
  已归档（0 未勾）。**残余（真机）**：满负荷下一条真委托轮能开工的复验没有。

⇒ **真正待裁决的只剩 3b.2**（审计官该不该读常务队列：`auditor-tool-face.js:44` 列了
`decision_queue`，而 `fleets.js:2404/2525` 的 `deputyGuard` 必 403，两条口径冲突）
**与 4.1**（智语召唤 vs 共席二选一）。


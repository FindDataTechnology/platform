# Design — add-personal-staff-fleet

> 目标：把"编成"一次定死，免得后面三个 change 各改一版口径。每条决定性判断都记反例。

## D1 · 内外必须是两个 pack，不是两个岗位

**判断**：内部团单独一个 pack，`publicFacing` 不声明（默认 false）；对外介绍继续用现有
`product-intro-fleet`（`publicFacing: true`）。**不接受**"一个 pack 里既有介绍岗又有评审岗"。

**依据**：`publicFacing` 在 `lib/pack-manifest.js:1601` 是 manifest 级布尔，运行时按包决定岗位的工具面
（`product-intro-fleet.seed.json` 的自述："本包声明 publicFacing=true：其岗位运行时只挂公开工具面"）。
所以同一 pack 内无法让 A 岗只看公开面、B 岗看内部面。

**反例（已否）**：一个六岗团，靠 persona 里写"不要提内部信息"来隔离。
否掉的理由：本项目既有纪律是「信任不靠提示词」——披露闸、授权闸都做在服务端；
用 persona 文字做隔离，等于把披露边界降级为一句嘱咐。

**代价（如实记）**：两个 pack ⇒ 两支舰队 ⇒ 幕僚长不能靠编导边直接指挥介绍团（见 D2）。

## D2 · 跨团路由 = 幕僚长直派（preset id）+ 房间共席；不做 a2a

**判断**：幕僚长用 `delegate_task` 直派给本 cell 的 persona 预设（评审官/侦查官/书记的 preset id）；
人看的那一面是同一个智语空间里共席、@点名。**不**把内部团上架为 Agent Service、**不**新增编导边。

**依据（实读，不是推断）**：`POST /api/delegation/tasks`（`server/routes/delegation.js:75`）对 `persona`
只做两条校验——不是自己、以及（若有 facade 边界）在声明的名单内。**没有任何舰队归属检查**——
参数就是 preset id。而舰队岗位的 `targetId` 落库时正是 preset id
（`server/fleet-provisioner.js:74-93`：`pack-preset → presetId`、`existing-persona/auditor → id`）。
所以**同 cell 内跨舰队直派在结构上成立**，且对"介绍团"（已装的公开包）同样成立。

**反例（已否）**：把介绍团上架为 Agent Service 让幕僚长 a2a 调用。
否掉的理由：a2a 要求目标在市场上架（`entry.mode === "a2a"`），这会把内部团卷进发布与计费，
与 D1 的隔离目的相反。**留作 v2**：若真需要"无人在场也自动分诊"，届时做的是舰队↔舰队编导边。

**如实记的边界**：直派要求目标预设**已在 cell 里物化**（装包并实化之后）。所以"介绍团能不能被直派"
取决于它是否装在这台 cell 上——这属于部署事实，不属于代码事实。

## D3 · 书记先"诚实降级"，不先"凭记忆"

**判断**：进度页由 `add-progress-feed` 产出。在进料器接通之前，书记对"项目最新进度"的回答
MUST 是「进度未知：进料未接通」，并给出它实际能读到的范围。

**依据**：本项目反复吃过的形态——**"上产 ≠ 可用"**，且静默失效最坏
（`docs/personal-agent-status-2026-11-10.md` §十：`MANDATE_VERDICT_TOKEN` 缺一个键，
整条对外链结构性不可用，不报错、只是不发）。一个"看起来知道进度"的书记比一个"承认不知道"的书记危险得多。

**反例（已否）**：v1 先让书记读 git 的本地 clone。
否掉的理由：团队跑在平台上，读不到我这台 mac 的仓；且这与 change 2 的进料设计重复。

## D4 · 审计官复用既有岗位类型，不新造

**判断**：审计官 = 既有 `kind:"auditor"` 岗位（`server/fleet-provisioner.js:82`），投裁决用既有
`auditor_submit_verdict`（`server/fleet-mcp.js:191`），准入用既有 `auditorAllowedFor`
（`lib/auditor-tool-face.js`）。装配只加两件事：**反例集**与**无委托状不设岗**的显式说明。

**依据**：11-09 explore 写"审计官要新造"，实测已在产（`server/auth.js:152` 有专用路由闸）。
它的职责是回答"这是主人的真实偏好，还是你拿推演当偏好"；与专家共用同一上下文会一起走偏，
所以它的输入 MUST 含**被主人推翻过的历史**（反例），否则它会为追认既有结论找理由。

**工具面是白名单，且不含文档库**（`lib/auditor-tool-face.js` 实读）：只有 `decision_queue`、
`fleet_spec_read`、`fleet_turns_read`、`memory_query`、`memory_recent`、`memory_overview`、
`auditor_submit_verdict` 七个，**没有 `search_library` / `read_document`**。
这是有意的（deny-by-default：会发、会写、会执行的审计官就变成了又一个要看着的演员）。
**推论：反例集必须写进永忆**（`memory_query` 够得着的地方），放文档库里审计官读不到。

**反例（已否）**：让审计官做"第二意见专家"（同 prompt 再跑一次）。
否掉的理由：同上下文同模型同 prompt 的第二次采样只会加固第一个答案的措辞，不会产生异议。

## D5 · 只有书记挂节奏；审计官的「两段式」是队列驱动，不是编导边

**判断**：幕僚长 / 评审官 / 侦查官 = 会话型（无 `cadence`）；审计官 = 两段式（复核**拍板队列里的判断**，
不是等某条边触发）；**只有书记**是节奏型（进料接通后每天 1–2 次）。

**审计官为什么不能进边（实读发现，改了我原来的设计）**：`server/fleet-orchestration.js` 有显式拒绝
`auditor_not_orchestratable`——

> 审计官不进工作图（2026-11-10）。它审的是「判断」，编导边搬的是「活」。把它放进边里，
> 它就成了自己参与的那条工作流的一部分——审自己参与的活，是利益冲突，也是它唯一不该有的处境。
> …审计官的结论通过**拍板车道**回到主人，不经编导边。

所以种子里的 `orchestration.edges` 只有幕僚长→三岗三条 `dispatch`，**没有任何一条碰审计官**。
我原设计的 `handoff 评审官→审计官` 会被线上校验器直接拒（`auditor_not_orchestratable`）。
两段式的真实机制：专家结论落到拍板队列 → 审计官用 `decision_queue` 读、用 `auditor_submit_verdict` 投。

**依据（成本是乘法）**：五岗 × 每 2 小时 = 60 回合/天；会话型团队不产生定时回合
（`product-intro-fleet.seed.json` 已实证：无 cadence 的岗位直接通过 `parseFleetTemplate`）。
新增任何一个节奏岗都要单独论证，这条写进规格。

**反例（已否）**：给评审官挂"每天扫一遍新需求"。
否掉的理由：`demands/` 今天只有 2 个文件（`demand.md` + 一个 xlsx），扫不出一支团队一天的价值；
等真的有需求流（客户侧信号接进来）再单独立项。

## D6 · 三个必须现场核实的点（不靠读文档断言）

| # | 待核实 | 怎么验 | 若为否的退路 |
|---|---|---|---|
| 1 | ~~同 cell 跨舰队 `delegate_task` 能否指向另一支舰队的岗位~~ **已核实：能** | `server/routes/delegation.js:75-140` 只校验「不是自己」+「facade 名单」；岗位落库的 `targetId` 就是 preset id（`fleet-provisioner.js:74-93`）⇒ 无舰队归属检查 | — |
| 2 | ~~模板能否表达 `auditor` 与 `cadence:null`~~ **已核实：能** | `server/fleet-template.js:30` 的 `TEMPLATE_TARGET_KINDS` 含 `"auditor"`；另有两条既有测试钉住（`a member may target an auditor`、`targetKind=auditor, not persona`）；`cadence:null` 已由 `product-intro-fleet` 实证 | — |
| 3 | 岗位字段够不够表达"侦查官"（它要读需求单与覆盖度） | 建岗后列出该岗实际工具面，逐名核对是否含 `search_library`/`read_document` | 补 `packId` 或工具白名单声明 |

**为什么单列**：本项目多次因"文档说支持"而上产发现不支持（`declared-not-mounted` 系列）。
三条里两条已从代码与测试读实，第 3 条要等实化后看真工具面。

## D7 · 不进市场，但种子入仓

**判断**：种子 JSON 进 `docs/fleet-templates/`，**不进** `STARTER_TEAMS`、不进官方卡墙。

**依据**：`add-official-starter-teams` 的入口是一条带断言的序列（座次要同时改 `length` 与 `advanced` 计数）——
把一个内部团塞进去会连带红三处断言；更重要的是种子里的 persona 会带内部车道名与判据，
而公开市场的说明卡是"教人怎么用"，两者受众不同。

**反例（已否）**：`unlisted` 上架。否掉的理由：`unlisted` 仍会进 registry 的可枚举面；
本 change 没有任何"给别人用"的需求，等有了再走 `add-official-pack-showcase` 那条已建好的门。

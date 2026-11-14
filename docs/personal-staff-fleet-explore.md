# 个人幕僚团（个人智能体团队）explore

> 2026-11-12 `/opsx:explore` 一轮。用户命题：「做一个我的智能体团队，不同角色替我处理不同问题——软件介绍、
> 新增需求评审、潜在需求评估等；记忆用永忆；知道项目最新进度；素材与智力要够用；常驻 cheap9；
> 微信 / 智语 / 网页三面一直能用。」
>
> 本文是**调研底稿 + 已定裁决**，不是需求单。立项按 §10 的 change 拆分走 OpenSpec。
> 前序文档：`docs/personal-agent-mandate-explore.md`（11-09，授权/判例/对外披露三层语义）。

---

## 一、本轮用户裁决（2026-11-12）

| 问题 | 裁定 |
|---|---|
| 团队住在哪 | **A：团队是平台上一等公民的舰队；cheap9 只是它的常驻 runner 分片。** 不做 cheap9 独立实例。**2026-11-12 追加裁决：先让团队在平台现有 cell 上跑通，cheap9 后置**（见 §八 的前置冲突） |
| 微信走哪条线 | **企微自建应用**（非公众号、非个人微信） |
| 项目进度的进料口径 | **git + openspec 走可复核巡检；我的 ZCode 会话记忆只同步蒸馏后的 handoff，不同步原始对话** |

三条裁定把 11-09 explore 的未决问题 4（一团还是多团）与 8（计费归属）各答了一半，剩余见 §11。

---

## 二、结论先行

1. **不需要新平台，也不需要新对象。** 团队=舰队（`agent-fleet-core`）、记忆=永忆、空间=智语、
   通道=bots + 群桥、常驻=`carrier:"runner"`（`agent-fleet-carrier`）——全部在产。
2. **真正的缺口只有三处，且都不是"加个角色"能补的**：
   - **进度进料**：项目最新进度今天只存在于我这台 mac 的三处（会话记忆 / 各仓 openspec / git 史），
     永忆里只有"团队自己回合里发生过什么"。没有进料管线，"知道最新进度"是 persona 里的一句自我暗示。
   - **素材不是检索层**：`collateral-2026-10/`、`demands/`、200+ spec 是散装文件。介绍团今天把话术
     **写死在 persona 里**——那是复述文案，不是带着素材回答。素材要走**文档库 + 永忆**两条腿。
   - **评审类岗位没有模板**：现有 6 支 starter 全是"产出内容"型；评审/评估是**否决型产出**（结论+证据+风险），
     判据必须来自 spec/约束/成本，不是来自 persona 的语气。
3. **内外必须是两个 pack。** `publicFacing` 是 **pack manifest 级**（`lib/pack-manifest.js:1601`），
   不是岗位级。介绍团对外（只挂公开工具面），评审团对内（读内部素材与成本）——同一 pack 做不到隔离，
   所以**至少两个 pack / 两支舰队**。这是硬约束，不是偏好。
4. **cheap9 的接法是既有杠杆，不是新工程**：岗位承载 `carrier` 已支持 `"runner"`；`agent_runners`
   是网关里的一张表（`gateway/packs.js:156`，列 `id/base_url/port_base/port_span/note`）；同型先例是
   `fd-infra-deploy/all-services/prod/agent-runner-c.yaml`（cheap-7，hostNetwork，2Gi 请求）。
5. **微信这边不用从零搭**：企微自建应用 adapter 已在产（`server/bots/wecom.js`，五字段
   CorpID / App Secret / AgentId / Callback Token / EncodingAESKey），且**同一个 Secret 已存在**
   集群 cell `1da519d4c1c0bf89` 的 `bots.credentials` 里（应用名「智语」，见记忆
   `wecom-kf-live-tenant-facts-2026-11-12.md`）。要定的是「绑不绑房间」，不是"能不能接"。

---

## 三、现状核查（实读坐标，2026-11-12）

### 3.1 组织与执行

| 能力 | 坐标 | 对本命题的作用 | 缺口 |
|---|---|---|---|
| 团队一等公民 | `openspec/specs/agent-fleet-core/spec.md` | 岗位树/节奏/KPI/编导边/拍板/花销 | — |
| 岗位承载 | `agent-fleet-carrier`：`member.carrier ∈ {cell, worker, runner, auto}`，三层解析 + fail-open | **cheap9 落地的正门**：岗位钉 `runner` 即远端执行 | 需名册行 + 部署 |
| 多机分片 | `agent_runners(id, base_url, port_base, port_span, note)`，`gateway/packs.js:156/1069/1077` | 加机器 = 加一行 | 无管理面（直写库/API） |
| 审计官 | `server/fleet-provisioner.js:82`（`kind:"auditor"`）、`server/fleet-mcp.js:191`（`auditor_submit_verdict`）、`server/auth.js:152` | 11-09 explore 说"要新造"，**实际已在产** | 缺种子/模板与"输入必须含反例"的装配 |
| 委托状 / 判例 | `agent-personal-mandate`、`agent-personal-deputy`（均已归档） | 域×模式×动作×知情披露；判例分级 | 披露闸递裁决侧正在修 |
| 披露闸 | `openspec/changes/fix-mandate-verdict-client-injection`（在途） | 对外应答前取裁决 | **上线前必须真接通**（此前恒 `no_verdict_client`） |
| 常驻 | `agent-residency`：不被 idle 回收、warm zone、跨天上下文 | "一直能用"= 不冷启，不是一直烧 token | — |
| 回合记账/定价 | `agent-turn-metering`、`agent-turn-pricing`（词元价目，ADR-0011） | 谁花钱看得见 | 个人团的钱从哪个池出未定（§11 Q4） |

### 3.2 三个面（网页 / 智语 / 微信）

| 面 | 坐标 | 形态 |
|---|---|---|
| 网页 | 平台 SPA 会话 + `/fleets/<id>` 驾驶舱 | 直接对话 / 看报数 |
| 智语 | `zhiyu-room`（多智能体共席）+ `fleet-room-bridge`（团队动态流入 + **一键召唤部署成员**） | 团队的会议室；人是可被召回的缺席者 |
| 微信 | `server/bots/wecom.js` 自建应用 → `bot-<botId>-<sha1(chatKey)16>` 持久会话；**或** `zhiyu-im-bridge`：企微群消息落房间、房间回答寄回群 | 两条路，见 §7 |

### 3.3 记忆与素材

| 能力 | 坐标 | 作用 |
|---|---|---|
| 永忆 | `fd-memory`；契约 `agent-memory-foundation`（**metadata 是一等字段、可建索引、可结构化筛选**；L0→L1→L2→L3；不删页只 supersede） | 判例 / 事实 / 进度摘要 |
| 文档库工具 | `document-library-tools`：`list_library` / `search_library` / `read_document` / `fetch_document_file`，**已挂到聊天回合、舰队执行回合、房间成员** | 原始素材（话术/PPT/spec/需求单）按需检索 |
| 素材广场 | `agent-materials-plaza` | 是"能力/工具"的目录，**不是项目语料**——别混用 |
| 蒸馏 | `memory-distiller`（观测→交接→事实）、`memory-eval`（三臂对照） | 把回合史压成可召回事实 |

---

## 四、拓扑

```
        你 ── 网页 ──┐
            智语空间 ─┼──> 同一支团队（舰队）──> carrier=runner ──> cheap9 分片
        企微群/1:1 ──┘         │
                               ├── 内部团（pack A，publicFacing=false）
                               │     幕僚长 · 评审官 · 侦查官 · 书记 · 审计官
                               │     工具面：文档库 + 永忆 + 内部面
                               │
                               └── 对外团（pack B，publicFacing=true）
                                     产品向导 · 五线专家（= 现有 product-intro-fleet 六岗）
                                     工具面：只公开面，词表 v4，内部车道名零出现
```

**为什么是两个团队而不是一个六岗团**：`publicFacing` 是 pack 级（§2.3）。介绍官与评审官必须在
**不同的工具面**里运行，否则一次"介绍下柏讯"就可能把内部排期带出去。这不是洁癖，是披露边界。

**跨队路由今天是房间，不是编导边**：`delegate_task` 只打本 cell 的 persona 或市场上的 a2a 服务
（`agent-delegation-tools` / `agent-delegation-a2a`），**没有"舰队↔舰队"的编导边**。所以
「幕僚长把问题分流给介绍团」这件事，今天只能靠：① 同一个房间共席、@点名；② 介绍团上架为
Agent Service 后走 a2a。**这条要在 change 里显式选择，不能默认它会自己发生。**

---

## 五、岗位设计（内部团五个）

| 岗 | 形态 | 输入 | 输出 | 判据来源 |
|---|---|---|---|---|
| **幕僚长** | 会话型，唯一出站 | 你的一句话 / 群里的一句话 | 分诊、汇总、口径统一 | 授权状（mode per 域） |
| **评审官** | 会话型 | 一份需求 / 一个在途 change | `做 / 不做 / 改小` + 证据行 + 风险 + 工作量带 | 现行 spec + 约束 + 已有实现坐标 |
| **侦查官** | 会话型 | 一句模糊想法 / 客户侧信号 | 谁痛、痛多大、现有覆盖到哪、最小验证动作 | 需求单 + collateral + 覆盖度 |
| **书记** | **节奏型（唯一）** | git 变更 / openspec 状态 / handoff | 永忆页面（带 `source_commit`、`as_of`、`authored_by`） | 可复核（能指回 origin） |
| **审计官** | **两段式**（挂在评审/答复之后，非定时） | 专家结论 + **反例集**（你推翻过的历史） | `同意 / 异议放行（留痕）/ 阻断上报` | 判例分级（owner-authored > owner-approved > deputy-ruled） |

三条纪律（来自 11-09 explore，本轮沿用）：

- **幕僚长＝单一出站**：所有对外发言过一个角色，否则"以我名义说了什么"的账散在 N 个 agent 里。
- **审计官必须吃到反例**：与专家共用同一上下文会一起走偏。
- **判例分级**：代理起草、你原样发出的稿只能算 `owner-approved`；`deputy-ruled` 只作一致性统计，不作判例。

---

## 六、素材与记忆：两条腿，别混

```
  原始素材（话术/PPT/spec/需求单/公开文档）
        │  上传/同步
        ▼
   ┌─ 文档库（document-library-tools）──────────┐   按需检索，不占上下文
   │  list / search / read / fetch_file          │
   └─────────────────────────────────────────────┘

  判断与进度（结论、判例、进度摘要、"为什么这么定"）
        │  书记蒸馏
        ▼
   ┌─ 永忆（metadata 一等字段）──────────────────┐   每回合注入，有预算
   │  kind=decision|progress|precedent           │
   │  line=yizuo|lex|wire|qianmian|wanxing       │
   │  source_commit=<sha>  as_of=<date>          │
   │  authored_by=owner|agent:<post>             │
   └─────────────────────────────────────────────┘
```

- **永忆只放"判断"，不放"文件"**：文件进文档库；永忆放结论与它指回的证据坐标。metadata 让
  "某条线的近三个月决策"变成一次结构化查询，而不是全文相似度抽奖。
- **素材不腐靠 `source_commit` + 增量重切**：书记只重切 git 变过的文件，页页带抓取坐标。
- **不要把话术抄进 persona**：persona 只写"我是谁、我按什么纪律说话"；事实一律走检索。

---

## 七、微信入口：两条路，选一条

| | 路 A：bot 直连（1:1） | 路 B：企微群 ↔ 智语空间（`zhiyu-im-bridge`） |
|---|---|---|
| 你会看到 | 你在企微里跟一个应用对话 | 你在群里说话，团队在房间里共席，回答寄回群 |
| 团队多岗 | 只有一个 agent（幕僚长人格），要它自己 delegate | 多岗原生共席，@点名、广播可 pass |
| 已有代码 | `server/bots/wecom.js` 全在 | `zhiyu-im-bridge` 在产：绑定 `zhiRoomId`、铸 guest 席、回写去回响 |
| 成本闸 | 每 chat 一条会话，`allow_tools` 双开关 | 房间级：`日预算`、应答上限、熔断 |
| 风险 | 单 agent 若未真委托，等于"多岗"是假的 | 群里其他人也能触发团队回合（可接受/可收紧） |
| 建议 | 适合"我自己随手问" | **推荐**：这就是"我的团队在微信里"，且和智语/网页同一实体 |

**先决条件（不是代码问题）**：企微自建应用 Secret 只能人从企微客户端取（后台"查看"不产生网络请求）；
企业可信 IP 是 `103.236.94.60`（cheap3 出口），平台 pod 出口 `103.236.97.121` 不在白名单——
**若新应用要开 IP 白名单，得把实际出口加进去，或复用已有那条已通的 bot 行**。取到票 ≠ 能调接口（60020 在取票之后才出现）。

---

## 八、cheap9 落地（**已后置**，见下方实测与阻塞）

> 2026-11-12 二次探索后**降级为后置**：`carrier:"runner"` 的真实前置是「该岗位 persona 键匹配到
> 一个**已部署的 Agent Service**」，而部署要求该 pack 在网关可部署——与「内部团不入市场」冲突。
> 只把 `carrier` 改成 `runner` 而没部署，系统**不报错**，只是继续在原 cell 跑（fail-open，
> detail 留 `carrierFallback`）。详见 `openspec/changes/add-runner-on-cheap9/design.md` 的 D1–D3。

实测：**8 核 / 7GB / 30GB（空 28G）/ Docker 29.9.3 / tailnet 100.64.0.17 / 无公网入口 / 非 k8s 节点**。

| 项 | 值 |
|---|---|
| 落点 | `agent_runners` 加一行：`id=runner-d`、`base_url=<cheap9 tailnet>:<port>`、`port_base/port_span` 与容器一致 |
| 形态 | 裸 docker（cheap9 不是集群节点）；镜像用现役同代 `ccr.ccs.tencentyun.com/law-bench/platform:sha-434ca37` |
| 容量 | runner 预算 3072MB；一支六岗团按 pod 计一次（`podCost` 160，`podMaxInflight 1`）——7G 绰绰有余 |
| 网络 | 只需 tailnet 内被平台网关寻址；**不需要公网入口**（微信 webhook 由平台侧收） |
| 回滚 | 岗位 `carrier` 改回 `cell`/`auto` 即离开 cheap9；容器 stop 不影响舰队定义 |
| 判据 | 不是 `docker ps`（会一闪而过）——看 `docker logs` + 名册行 + 岗位回合的 carrier 回显 |

**别把平台本体搬上去**：platform + Mongo + PG + rustfs 装不进 7G，而且智语/网页/公众号都要另开入口。

---

## 九、成本与智力

- **常驻 ≠ 一直烧**。会话型岗位 `cadence:null`（`product-intro-fleet.seed.json` 已实证这个形态：
  "会话型团队无运营语义，不设 KPI、无 cron"）。唯一吃定时成本的是书记（每天 1–2 次进料）。
- **乘法在哪**：若 5 岗都挂 2 小时节奏 = 60 回合/天。本设计只有 1 岗挂节奏。
- **模型走词元网关**（ADR-0011，禁自接外部厂商）。评审需要长上下文 + 强推理；注意既有坑：
  reasoning 模型不传 `max_tokens` 会假装超时。
- **上下文预算**：岗位级 `contextBudget` 已有；永忆注入要有预算上限，超了宁可少召回也不要截断正文。
- **钱从哪出**：个人团的回合走"主人池"还是"平台补贴"未定（`Settler` 语义，§11 Q4）。

---

## 十、建议的 change 拆分

| # | change | 内容 | 依赖 | 体量 |
|---|---|---|---|---|
| 1 | `add-personal-staff-fleet` | 内部团五岗种子（persona + carrier + 节奏 + contextBudget）+ 对外团沿用现有 intro pack + 两 pack 隔离声明 + 审计官装配（反例集） | 无 | 中 |
| 2 | `add-progress-feed` | 书记岗 + 进料器（git / openspec / 蒸馏 handoff → 永忆页面，带 `source_commit`/`as_of`/`authored_by`）+ 失败可见（拉不到 ≠ 没变化） | 1 | 大 |
| 3 | `add-runner-on-cheap9` | `agent_runners` 行 + 容器部署 + 岗位 `carrier:runner` + 回滚路径 + 判据 | 1 | 小 |
| 4 | `add-staff-fleet-channels` | 企微 bot 绑房间（或 1:1）+ 幕僚长分诊 + 智语空间召唤 + 网页入口核对 | 1、3 | 中 |

**上线前置**：`fix-mandate-verdict-client-injection` 必须已落且**做过一次真裁决**——否则披露闸
"一律不发"与"一律放行"在账本上同形。

---

## 十一、未决问题（进 change 设计期再答）

1. **跨队路由形态**：房间共席（@点名）够不够？还是把介绍团上架为 Agent Service 走 a2a？
   （编导边今天跨不了舰队——`delegate_task` 只打本 cell persona 或市场 a2a。）
2. **进料器跑在哪**：我 mac 上的 launchd/cron（有 git 与 openspec，但依赖这台机器开机）
   vs cheap9 拉 bare mirror（独立但要私仓凭据 + 28G 盘）。**推荐前者**：进料是摘要，允许有延迟。
3. **文档库怎么批量进**：`collateral-2026-10/` 与 200+ spec 是目录树，文档库的批量导入/目录语义要核。
4. **钱从哪出**：个人团回合走主人池 / 平台补贴 / 自有键？`Settler` 要落到个人场景。
5. **披露粒度**：域级（"财务话题一律不说"）还是事实级（"营收可说到量级"）？事实级准但维护贵。
6. **审计官异议是否阻塞**：仅留痕放行，还是必须你裁决？成本差一个数量级。
7. **打扰预算**：一天容忍几次叫醒？按"被忽略的卡片数"自适应，还是你直接设上限。
8. **书记的写权限边界**：它只写永忆，还是也能写"进度页"到文档库？写错一页比说错一句更难发现。

---

## 十二、风险

- **披露越界 > 误裁**：误裁可 reopen；泄露的金额/人事/未公开计划不能。这是两个 pack 的唯一理由。
- **判例污染**：代理起草、你原样发出的稿字面是你的口径，回喂会自我强化——三级分级是硬需求。
- **"知道进度"的假绿**：进料器静默失败时，团队会拿旧页面自信作答。**必须让"拉不到"与"没变化"可区分**
  （本项目反复吃过的坑）。
- **单点**：cheap9 是单机；它挂了团队退化为"冷启动到 cell"，不是不可用（`carrier:auto` 兜底）。
- **成本失控**：多岗 × 节奏 = 乘法；本设计只留 1 个节奏岗，新增节奏岗要单独论证。

---

## 十三、明确不做（v1）

- 不做 cheap9 独立平台实例（裁决 A）。
- 不做个人微信接入（法律与形态已定：只本机、只读、不分发）。
- 不做对外主动外呼 / 语音。
- 不新造"个人团队"实体——复用 fleet。
- 不让 agent 自行改授权状（提议进拍板，人批生效）。

---

## 十四、参考落点

- 岗位承载：`openspec/specs/agent-fleet-carrier/spec.md`
- 多机名册：`paas/gateway/packs.js:156`（建表）/`:1069`（读）/`:1077`（写）；先例 `fd-infra-deploy/all-services/prod/agent-runner-c.yaml`
- 审计官：`server/fleet-provisioner.js:82`、`server/fleet-mcp.js:191`、`server/auth.js:152`
- 披露闸：`paas/openspec/changes/fix-mandate-verdict-client-injection/proposal.md`
- 授权/判例：`openspec/specs/agent-personal-mandate/spec.md`、`agent-personal-deputy/spec.md`
- 记忆：`openspec/specs/agent-memory-foundation/spec.md`、`fd-memory/README.md`
- 素材：`openspec/specs/document-library-tools/spec.md`
- 智语：`openspec/specs/zhiyu-room/spec.md`、`fleet-room-bridge/spec.md`、`zhiyu-im-bridge/spec.md`
- 微信：`server/bots/wecom.js`（五字段）、`server/bots.js:4`（会话命名）
- 介绍团种子：`docs/fleet-templates/product-intro-fleet.seed.json`

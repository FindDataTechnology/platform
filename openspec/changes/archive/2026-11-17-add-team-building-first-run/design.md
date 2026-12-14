# Design — add-team-building-first-run

动机与范围见 `proposal.md`；行为契约见 `specs/`。本文只写**怎么落地**与为什么这样选。

## Context

改动前的事实（全部带位置，实施时不必重新考古）：

| 事实 | 位置 | 意味着 |
|---|---|---|
| 默认专家人设只有一句 coding agent | `dsh-profile-template/standard.agent.cordis.yml:21` | 模型手里有 `fleet_draft`，但没人告诉它该用 |
| 默认专家不裁剪工具面 | `dsh-profile.js` `faceForPresetFromPacks` 返回 null ⇒ `trimServersToFace` 安全阀 | 建队能力对**所有**部署的默认会话都可用 |
| 首屏只有建议卡 + 问卷 | `web/src/components/ChatWelcome.tsx:108-160` | 没有任何通向「建队」的入口 |
| 配方引用是精确相等 | `server/pack-manifest-source.js:206` `p.name === ref` | 改名即解析失败 |
| 三条配方指向的名字已全部退役 | `packages/core/src/lib/recipes.ts:66-90` | 问卷做完看到「不可用」 |
| 三个 `defaultExpert` 只在云端目录 | `catalog.js` `getChatAgentEntries` 合并且云端胜 | 自部署实例 switch 失败 |
| 团队架构师 pack `mcpServers: []` | 市场 `NoBBXkvxZnJNHlCrAwWp-w` | 窄面成空 ⇒ 全量打开 |
| 四个 Builder 里三个有 pack，作者只有种子 | `docs/{fleet,blueprint,pack}-author*.seed.json` | 智能体作者需上架 |
| 空声明即全量 | `lib/publish-tool-gate.js:92` `toolFaceErrors` 只检查**已声明的**引用 | 零声明绕过整道窄面门 |

## Goals / Non-Goals

**Goals**

1. 一个从没听过「实化」的人，第一屏就知道「我能让它给我造一支团队」。
2. 三条配方在**任意部署形态**（云目录 / 自部署 / 市场关）都不撒谎。
3. 四个 Builder 的窄面在运行时成立，而不只是在 spec 里成立。
4. 建队队进序列后，`official-starter-teams` 的既有断言（不自动安装、序列是呈现层、六支种子的豁免）逐条仍绿。

**Non-Goals**

- 不做画布编辑（挂 `complete-team-authoring-loop` 批 2）。
- 不新增建队写路径：门卡只承接 `fleet_draft` / `fleet_apply` 与 pack 三件套。
- 不改 `role-system` 的角色枚举（「我要一支团队」是意图，不是角色）。
- 不做自动安装/自动实化。

## Decisions

### D1 · 默认人设而不是新 pack 当默认专家

**选择**：在 `standard.agent.cordis.yml` 的 persona prefix 里追加一段「路由纪律」，而不是新建一个
「建队向导」pack 并设成默认专家。

**为什么**：新 pack 要发布、要每部署先装、要过发布门，而它的唯一作用就是一段人设文本；而且
pack persona 只对**选中该 pack 的会话**生效——用户不选它，仍然面对 coding agent。改 standard
预置是零安装、全覆盖、可回滚（一处文案）。

**代价**：默认会话同时是「写代码的」和「能建队的」，人设必须写得不冲突。写法上把建队纪律限定
在**用户明确要团队/专家**时才触发（其余情况照旧 coding agent），并把「不确定就先问」写进纪律。

**替代方案**：① 新建向导 pack（多一次发布 + 每部署先装，且不覆盖未选中者）——否；② 只改首屏
门卡不动人设（用户忽略门卡后仍面对纯 coding agent，「不懂的人」正是会忽略的那批）——否。

### D2 · 门卡三选一，且第三步才产生副作用

**选择**：门卡 → 三选一（团队 / 专家 / 不确定）→ 切专家 + 预填提示词；安装永远要用户再过一次确认。

**为什么**：「两者都有」（常驻团队 vs 会话专家）是两种不同成品，同一个入口无法表达，必须一次
分叉；而分叉之后的第一动作必须是**可撤销的预填**而不是自动安装，否则门卡就成了自动安装的
后门，与 `official-starter-teams`「SHALL NOT 产生自动安装」正撞。

**代价**：切专家走 `switchAgent` 的既有重启链（首轮 2–3 秒 child 重启）。可接受：就发生在
用户按下按钮之后，且失败会如实回执（门卡规格的第 3 条要求）。

**替代方案**：① 门卡只预填不切专家（用户还得自己找专家，等于没开门）——否；② 门卡直接装
Builder pack（违反不自动安装纪律）——否。

### D3 · 引用解析加「归一化重试」，不加别名表

**选择**：`resolvePackReferences` 在精确匹配失败后，按 `·`/空白归一化再匹配一次，并在结果里
带上命中的 listing 名。**不加** `recipe → packId` 的硬编码别名表。

**为什么**：配方是静态数据、市场名是人写的，二者必然再次漂移。别名表是第二份真源，漂移时
两份都错而没人知道；归一化重试 + 「结果里带命中的名字」让每次漂移**在回执里可见**（用户看到
「法律-合同 → 识律 · 合同审查套件」）。再加一条 recipe 目录测试对快照断言，漂移在 CI 就红。

**代价**：归一化匹配可能把 `数据-股票` 命中到 `柏讯 · 估值套件`——语义上接近但不完全同物。
因此同一批改动里把三条 recipe 的 ref **直接改成现名**（归一化只是兜底，不是主路径）。

**替代方案**：① 硬编码 packId（跨部署不稳定：市场 id 是 `randomBytes(16)` 铸的）——否；
② 只改 ref 不加兜底（下次改名又静默坏）——否。

### D4 · 专家降级要有第四种状态

**选择**：`expert` 结果从 `{selected|failed|skipped}` 扩为 `{selected|substituted|failed|skipped}`，
`substituted` 携带 `requested` 与 `selected` 两个 id。

**为什么**：今天 `switchAgentTo` 失败 → `{status:"failed"}`，而「本部署没有这个人」与「切换崩了」
是两件事：前者是**部署形态**（自部署无云目录），后者是**故障**。把两者压成 failed，新人分不清
「我该做什么」与「平台坏了」——这正是 `verify-the-broken-thing-not-its-neighbor` 那条纪律在同一
机制上的再次体现。

**代价**：确认清单要渲染第 4 种状态（一个 i18n 键）。极小。

### D5 · 窄面用「发布门判红」而不是「运行时补裁剪」

**选择**：在发布门加一条「四个官方 Builder 的 `mcpServers` 不得为空」；运行时裁剪逻辑不变。

**为什么**：运行时补裁剪＝在 `faceForPresetFromPacks` 里给 Builder 开特例——把「谁的窄面算窄」
的知识塞进运行时，且已上架的旧版本仍会全量打开（运行时不知道新旧）。发布门判红则保证**此后
每一次发布**都带窄面，配合本 change 里补声明 + 重新发布，存量一次性修好。

**代价**：旧版本在用户手动降级到旧版时仍然全量——已知，且发布门保证不会新增此类版本。

**替代方案**：① 运行时硬编码 Builder 面的白名单（第二真源 + 旧版不修）——否；② 只是文档提醒
作者（2026-11-10 审计官三件空工具名就是这个形态，没挡住）——否。

### D6 · 「我要一支团队」是意图位，不是第五个业务角色

**选择**：`intent profile` 增加一个独立的 `wantsTeam` 意图标记（或等价字段），不加入
`BUSINESS_ROLES`。

**为什么**：`BUSINESS_ROLES` 是公开契约（布局预设、食谱、词表、header 都按 slug 走），加一个
非业务值的 slug 会污染布局解析与 `roleAdmissionGroups`；而角色驱动的是「哪些包/哪个看板」，
「我要造东西」驱动的是「去哪条通道」，两者维度不同。

**代价**：`readIntent`/`validateAnswers`/`effectiveIntent` 各加一个字段的读写与校验。

### D7 · 建队队四岗被动（无 cadence），架构师做分诊

**选择**：Builder 建队队四位成员都以「会话型/被动岗」进入（`cadence` 缺席），编导只有三条
`dispatch`：团队架构师 → 蓝图构造师 / 智能体作者 / 分身工坊。

**为什么**：建队是**被叫醒**的动作，不是定时动作；给四个岗排班只会产生「今天没人提需求，
本回合无构造请求」这种空转报数，正是平台自己反对的。但四岗**平权**也不成立——既有种子库守恒
测试（`test-fleet-templates.mjs` 的 `SEED_ORCHESTRATION_NARRATIVE`）要求每支官方种子带编导段，
而「用户一句话说不清要哪种产物」恰恰需要一个分诊口：架构师已持有 `fleet_draft` 与团队视角，
由它判断「这是团队 / 模板 / 专家 / 分身」再派单，比让用户自己挑更符合门卡「不确定」那条路。
`personal-staff-fleet` 已验证这个形状（幕僚长 → 三岗 dispatch）。

**代价**：说明卡必须写清「这队不会自己开工，你叫它才动」；架构师的 persona 不管越界
（它只分诊不代做），但编导边只表达**许可**，不强制它代做。

**替代方案**：① 四岗平权无编导——否（过不了种子库守恒闸，且「不确定」路径无落点）；
② 四岗全排班——否（空转 + 与「被动岗」既有概念冲突）。

## Risks / Trade-offs

- **[默认人设变长，通用助手变啰嗦]** → 建队纪律只在用户要团队/专家时触发；用一条 persona
  断言测试钉住「coding agent 基句仍在」，并限制新增段 ≤ 一段（约 8 行）。
- **[`switchAgent` 重启让门卡首步有 2–3 秒空窗]** → 门卡进入 pending 态并显示「正在切换」，失败
  按 D4 如实回执；不静默回落到通用助手。
- **[归一化匹配误命中语义不同的包]** → 主路径是直接改名；归一化只在回执里标注命中名，且 recipe
  目录测试对快照断言，误命中在 CI 暴露。
- **[发布门判红可能挡住正在进行的其它发布]** → 只对四个官方 Builder 的**上架目标**生效，
  按 registryName 在部署侧名单里判定；其它 pack 行为逐字节不变（有回归断言）。
- **[建队队进序列会改变「序列钉五支」的既有测试]** → 该测试同步改为「成品序列 + 造队 1 支」，
  并把 `product-intro-fleet` 的豁免断言原样保留（有回归断言）。

## Migration Plan

1. **批 1（食谱）**：三条 ref 改现名 + 归一化兜底 + expert 四态。可独立发布，旧前端忽略新状态字段仍工作。
2. **批 2（门 + 人设）**：门卡与三选一 + standard persona 段。前端与 persona 同版出片（persona 在镜像里）。
3. **批 3（Builder 资产）**：团队架构师补声明并重新发布（v+1）、智能体作者上架、建队队种子铸造上架、
   `packGuides.STARTER_TEAMS` 加一项、发布门判红段。
   - 回滚：发布门判红可单独回滚（旧版重新发布即回到不判红）；已上架的建队队可下架，不影响其它序列成员。
4. **批 4（收口）**：`complete-team-authoring-loop` 批 2 落地后，把「门 → 建队 → 改 → 点燃」写成
   端到端验收（本 change 的 tasks 只声明依赖，不实现）。

生产验证：每批走 `fd-build-channel` 判路 → 出片 → pod 内实证（食谱三条 ref 在真实市场解析；
门卡三选一真机点一次；Builder 面 `tools/list` 实证窄面）。

## Open Questions

无——影响 spec / 方案 / 任务拆分的未知都已在 D1–D7 定案。

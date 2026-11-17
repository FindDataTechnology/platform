## Why

新人第一天面对的是一个**不能建队的建队平台**：默认专家的人设只有一句「You are a coding
agent」（`dsh-profile-template/standard.agent.cordis.yml:21`），首屏四张卡全是查文档/列技能/
查证/写周报（`web/src/components/ChatWelcome.tsx:136-160`），而「造一支团队 / 造一个专家」的
能力早就装在每个部署里（`mcp.json` 的 `fleet-architect` / `blueprint-author` / `pack-author`
三条 loopback 桥）。用户必须自己知道「要先装一个叫团队架构师的包、再去市场订阅、再实化、
再点燃」才能开始——一句话能解决的事被拆成五个面九个点击。

同时首配食谱已经指向不存在的名字。三条 recipe 的 pack 引用是**精确相等匹配**
（`server/pack-manifest-source.js:206` `p.name === ref`），而市场早已改名：

| recipe ref（`packages/core/src/lib/recipes.ts`） | 市场现名 | 结果 |
|---|---|---|
| `法律-合同` | 识律 · 合同审查套件 | 解析不到 |
| `数据-股票` | 柏讯 · 估值套件 | 解析不到 |
| `数据-中国经济` | 柏讯 · 宏观研究套件 | 解析不到 |

三个 `defaultExpert`（`pack-contract-reviewer` / `pack-industry-analyst` /
`pack-industry-analyst-macro`）只存在于云端 `AGENTS_CONFIG_URL`，自部署实例 switch 会失败。
所以今天新用户做完问卷，看到的是「不可用」，门开得再大也通向坏房间。

第三个缺陷：已上架的「团队架构师」pack（`NoBBXkvxZnJNHlCrAwWp-w`）manifest 里
`mcpServers: []`。按 `lib/pack-manifest.js:387 effectiveMcpTools` + `dsh-profile.js`
`faceForPresetFromPacks`，空声明 ⇒ 不裁剪 ⇒ **全量工具面**——spec 想要的「只产草稿」窄面
（`builder-team-templates`「工具面 SHALL NOT 提供批准/铸造」）在运行时不成立，`fleet_apply`
与 `bash` 都在里面。

## What Changes

- **默认专家会建队**：`standard` 预置的 persona 增加一段路由纪律——用户说「要一支团队」走
  `fleet_draft` → diff → 批准 → `fleet_apply`；说「要一个专家帮我 X」走 pack 三件套
  （`pack_market_servers` → `pack_validate` → `pack_save`）；说「不确定」先问两个问题。
  纪律与四个官方 Builder 的既有边界一致，不新造第四种产物。
- **首屏开一道门**：welcome 状态在四张通用卡之上增加一张「我要一支团队」门卡，点开是三选一
  （团队 / 专家 / 不确定）。选择只在**用户按下按钮后**发生，不自动装包、不自动切专家。
- **食谱改正名**：三条 recipe 的 `packs` 改为市场现名；`defaultExpert` 只许指向**本部署可解析**
  的专家，解析不到时如实降级为 `local` 并在确认清单里说明（不静默失败）。
- **Builder 四员成为默认深度路径**：官方 starter 序列增加「建队三件套」一支（团队架构师 /
  蓝图构造师 / 智能体作者 / 分身工坊），位置在客服班组之后、进阶示范之前，并明确它是
  **造东西的路径**而非领域团队。
- **工具面收窄（缺陷修复）**：团队架构师 pack 声明 `mcpServers` 为 `fleet-architect` 的五件
  与 `actions-mcp` 的 `propose_action`；智能体作者上架（种子已存在，桥已在 `mcp.json` 与
  `platform.bundle.json`）。四个 Builder 一律声明窄面——**空声明等于全量**，不再被当作
  「要么全部要么不给」的中立选择。

## Capabilities

### New Capabilities

- `team-building-first-run`: 新用户「从一句话到一支可点燃的团队」的首屏门径——门卡的呈现与
  三选一分叉、每一步的如实回执（装了什么/没装成什么/为什么）、以及默认专家在建队请求上的
  路由纪律。只做发现与承接，不改任何安装/实化/铸造语义。

### Modified Capabilities

- `intent-onboarding`: recipe 的 pack 引用 SHALL 解析到当前在架名；`defaultExpert` SHALL 在
  本部署可解析，否则如实降级而非报告「已选中」；问卷 SHALL 接受第三条路径「我要一支团队」
  （不是业务角色，不写角色指派）。
- `chat-welcome-state`: welcome 状态 SHALL 多一张门卡；「4 张建议卡」的既有契约改为「4 张建议卡
  + 1 张门卡」，门卡不占用建议卡位、不改变跟随专家的既有行为。
- `official-starter-teams`: 序列 SHALL 含一支「Builder 建队队」（四岗），并 SHALL 明确它是
  造队路径而领域团队是成品路径；第六支 `product-intro-fleet` 的既有豁免不变。
- `builder-team-templates`: 四个官方 Builder 的 pack SHALL 声明非空 `allowTools` 窄面；
  空 `mcpServers` 声明 SHALL 被发布门判红（今天会静默全开）。

## Impact

**服务端**：`packages/core/src/lib/recipes.ts`（三条 ref + expert 解析约束）、
`server/pack-manifest-source.js`（引用匹配的别名容错）、`server/onboarding.js` +
`server/routes/onboarding.js`（第三条路径与 expert 降级回执）、
`lib/publish-tool-gate.js` 或发布门既有段（空声明判红）、`dsh-profile-template/standard.agent.cordis.yml`
（persona 路由段）。

**前端**：`web/src/components/ChatWelcome.tsx`（门卡）、新增门卡三选一面板组件、
`web/src/components/IntentOnboarding.tsx`（第三条路径）、`web/src/lib/packGuides.ts`
（starter 序列加一支）、`web/src/locales/{zh-CN,en,es,fr,ja}/common.json`（门卡与分叉词条）。

**资产**：`docs/fleet-architect.seed.json`（补 `mcpServers`）、`docs/pack-author.seed.json`
（上架）、新增 Builder 队种子 `docs/fleet-templates/team-builder-fleet.seed.json`、
`fleet-packs` 台账回填 packId。

**不做**：不新造团队实体、不加自动安装、不改 `fleet_draft`/`fleet_apply` 的写面语义、不改
画布编辑（挂 `complete-team-authoring-loop` 批 2）、不动 `complete-creator-loop` 的发布门。

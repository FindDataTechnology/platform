# Proposal

## Why

我们已经把「上下文经济学」做在了工具面：`allowTools` / tool face / focused mode 让一个角色只背它需要的工具。技能面完全没有对应物——`skill-invocation` 的契约是「技能目录里的每个 `SKILL.md` 都进系统提示词」，于是装 N 个技能就是 N 条 description 常驻上下文，装 3 个 pack 就是 10N 条。一个 pack 上限 10 个技能（`PACK_LIMITS.maxSkills`），一个角色还能再挂用户技能，叠加后系统提示词里的技能段与真正用到的技能数不成比例。

参考 `yetone/magpie` 的 skill router：只写**一个** router 技能，它的 `SKILL.md` 列出其余技能的名字、描述与路径；模型按需读被列出的那个文件。在能区分「模型可调用」与「仅用户可调用」的 harness 上再写 stub（描述不进提示词，`/name` 仍可打），使路由不损失可发现性。dsh 已经消费 `disable-model-invocation` / `user-invocable`（`skill-invocation` 的物化契约保留这些字段），所以 cell 侧不需要新的运行时能力，只缺这个形状。

## What Changes

- **订阅者本地的 router 开关**：一个「技能走路由」偏好，默认关；开时该 cell 的技能面收成一个 router 技能。这是**订阅者侧偏好**，不进 pack manifest，不随包发布——创作者无法强制路由，订阅者也不因装包被改。
- **router 技能的内容契约**：一个 `SKILL.md`，frontmatter 只有 router 自己的 name/description；正文逐个列出被路由技能的名字、完整描述与 `SKILL.md` 路径。描述预算不足时按整名截断并交代「另有 N 个列在正文」，不把名字截半。
- **按 harness 能力诚实降级**：只有 catalog 声明了「可写命令目录」或「技能目录支持仅用户可调用」的 harness 才拿 stub；其余 harness 保留每个技能自己的直连（并如实报告为何不路由）。cell（dsh）与 facet CLI 的编辑器目标共用同一条判定。
- **直连例外**：`user-invocable: false` 的技能、`disable-model-invocation: true` 的技能、用户显式「保持直连」的技能、以及与该 harness 既有同名条目冲突的技能，都保留自己的条目、不列进 router。
- **路由不改变可调用性**：被路由的技能在支持 stub 的 harness 上仍以原名可打；不支持的 harness 上，router 正文明确要求模型去读该技能文件。
- **写入可撤回**：router 条目、stub 与 router 目录都属于我们写的字节——撤下 router 时逐字节还原，用户自有内容与其它写面（永忆记忆块）不动。

## Capabilities

### New Capabilities

- `skill-router`: 订阅者本地的技能面收束——开关语义、router 技能内容契约（含描述预算与截断规则）、按 harness 能力的 stub/直连降级、直连例外清单、以及「路由不改变可调用性」与「写入可撤回」两条边界。

### Modified Capabilities

（无 requirement 变更——本 change 以 ADDED 需求挂到既有能力下，不改既有条款。）

## Impact

- **新/改代码**：`skill-materialize.js`（router 根与 stub 的物化）、`dsh-profile.js` 的 skills patch 组合（router 入口替换逐技能根）、`server.js` / `db.js`（订阅者偏好与「直连」标记的持久化、`list_skills` 如实反映）、`facet/cli/facet.js`（编辑器车道的 router 写入）、`lib/harness-catalog.json` 与 `lib/harness-catalog.js`（声明每个 harness 是否支持 router stub 的落点能力）。
- **数据**：一条订阅者偏好（router 开/关）+ 每个技能的「直连」标记；无 pack 侧数据变更。
- **兼容**：默认关 = 今天行为逐字节不变；开关关闭或撤回后，技能面回到逐技能直连。
- **依赖**：写入与撤回直接复用已归档的 `harness-library-modules` 共享台账（`lib/applied-ledger.js`，`record`/`retract`/`list`），不另起第二本账。catalog 的四类模块落点字段（`commandsDir` / `rulesDir` / `subagentsDir` / `instructionsFile`）也已在主规格，本 change 在 `install` facet 上新加 `skillRouter` 一项。

## Assumptions / Non-Goals

- **非目标**：不改变 pack 声明面（技能仍是 pack 的技能，router 只是呈现形态）；不做跨 harness 的技能同步；不做 magpie 的 `run_code`（技能内代码执行）——那是另一条执行面能力。
- **前提**：`skill-invocation` 的「每个技能描述进提示词」是现状真源；本 change 的价值主张由此成立。
- **验证前提**：router 是否真的省上下文，按 `criterion-must-fire-on-real-data` 用真实 pack 在真实 harness 上量（技能段 token 前后对照），不以「实现完成」代替。

# skill-router Specification

## Purpose

订阅者本地的技能面收束：把「每个技能一条 description 常驻系统提示词」换成「一个 router 技能 + 按需读取」，并在能区分模型/用户调用面的 harness 上保留原名的可直接调用性。它管呈现形态，不改技能内容与 pack 声明面。

## Requirements

### Requirement: 技能路由是订阅者本地偏好，默认关闭

系统 SHALL 提供一个「技能走路由」的本地偏好，默认关闭。该偏好 SHALL 属于订阅者所在 cell（或订阅者的编辑器环境），MUST NOT 由 pack manifest 声明、MUST NOT 随包版本发布、MUST NOT 因安装或升级任何 pack 而改变。

关闭时，技能面 SHALL 与引入本能力前逐字节一致：每个技能以自身目录进入技能面，每条的 description 进系统提示词。

#### Scenario: 默认关闭不改行为

- **WHEN** 一个 cell 安装一个带多个技能的 pack，且从未打开技能路由
- **THEN** 每个技能仍各自进入技能面，系统提示词中的技能条目与装包前一致

#### Scenario: pack 无法强制路由

- **WHEN** 一个 pack 的 manifest 试图声明让订阅者技能走路由
- **THEN** 该声明不生效，校验或安装报告把该键标为不支持

### Requirement: router 技能收束技能面为单一条目

路由打开时，技能面 SHALL 以一个 router 技能代表被路由的全部技能：它的 frontmatter 只含自身的 name 与 description，正文逐个列出每个被路由技能的名字、完整描述与其 `SKILL.md` 路径。系统提示词中 SHALL 只出现路由技能的 description，MUST NOT 再出现每个被路由技能各自的 description。

路由技能的 description SHALL 在字符预算内按**完整技能名**截断：放不下全部名字时，列出能放下的整名并以「另有 N 个列在本技能正文」结尾，MUST NOT 截断到一个技能名的中间。

#### Scenario: 提示词只剩一条描述

- **WHEN** 路由打开，cell 内有 10 个技能
- **THEN** 系统提示词里与技能相关的 description 只有路由技能这一条，另外 10 条技能描述不出现在提示词中，而全部出现在路由技能的正文里

#### Scenario: 描述预算不足时整名截断

- **WHEN** 被路由技能的名字总长超出路由技能 description 的预算
- **THEN** description 只列出整名能装下的那些并交代「另有 N 个」，MUST NOT 出现半截技能名

### Requirement: 路由不损失可发现性与可调用性

路由打开后，每个被路由技能 SHALL 仍能以它的原名字被调用：在能区分模型调用与用户调用面的 harness 上，系统 SHALL 为该技能写一个 stub（仅用户可调用、模型不自动加载），使 `/name`（或该 harness 的原名调用形式）仍可用而其 description 不进提示词；模型在需要时按 router 正文给出的路径读取该技能的 `SKILL.md` 并遵循它。

在无法区分两种调用面的 harness 上，系统 SHALL NOT 为该技能写 stub，且 router 正文 SHALL 明确指引模型读取对应技能的 `SKILL.md` 文件。

#### Scenario: 支持 stub 的 harness 保留原名调用

- **WHEN** 路由对 dsh（或任何声明了「技能目录支持仅用户可调用」的 harness）打开
- **THEN** 一个被路由的技能仍以原名的斜杠命令出现、可被调用，且其 description 不在系统提示词中

#### Scenario: 不支持 stub 的 harness 只靠正文指引

- **WHEN** 路由对一个无法区分模型/用户调用面的 harness 打开
- **THEN** 该 harness 不为技能写 stub，路由技能的正文给出读取该技能文件的指引

### Requirement: 直连例外保留各自条目

以下技能 SHALL 保留自己的技能条目、不列进 router：`user-invocable: false` 的技能、声明 `disable-model-invocation: true` 的技能、用户显式标记「保持直连」的技能，以及与该 harness 已有同名条目冲突的技能。一个技能若因这些原因留在直连，SHALL NOT 同时出现在 router 正文里。

#### Scenario: 标记仅用户可调用的技能不被路由

- **WHEN** 一个技能声明 `user-invocable: false`
- **THEN** 它保留自己的条目，不出现在 router 正文中

#### Scenario: 保持直连的技能不被路由

- **WHEN** 用户把一个技能标记为保持直连
- **THEN** 该技能保留自己的条目，router 正文不列它

### Requirement: 按 harness 能力声明路由支持，缺省如实报告

每个 harness 在能力目录里 SHALL 可声明它是否支持 router stub、以及 stub 的落点（命令目录，或技能目录中「仅用户可调用」的形态）。一个未声明支持的 harness，路由对它 SHALL 退化为全直连，并在开关状态里如实例出「该 harness 不支持技能路由」及原因；MUST NOT 猜测 stub 路径。

#### Scenario: 未声明支持的 harness 全直连

- **WHEN** 路由对一个未声明 stub 能力的 harness 打开
- **THEN** 该 harness 的技能全部保持直连，开关状态报告该 harness 不支持路由

#### Scenario: 声明支持的 harness 走路由

- **WHEN** 一个 harness 声明了 stub 能力与落点
- **THEN** 路由对它生效：写 router 条目与该 harness 原生形态的 stub

### Requirement: router 写入可逐字节撤回

router 技能条目、stub 与其目录 SHALL 作为「我们写的字节」被记录，撤下路由时逐字节还原：用户自有技能、其它写面（例如记忆区块）写入的内容、以及被路由技能各自的原始文件 MUST 保持与打开路由前一致。一个被用户改过的 stub SHALL 在撤回前提示确认，MUST NOT 静默覆盖或静默删除。

#### Scenario: 关闭路由后逐字节还原

- **WHEN** 路由打开后又关闭
- **THEN** router 条目、stub 与 router 目录消失，用户自有技能与各被路由技能的文件逐字节回到打开前的状态

#### Scenario: 被改过的 stub 撤回前提示

- **WHEN** 用户修改过一个由路由写入的 stub 再关闭路由
- **THEN** 系统提示该 stub 已被改动并要求确认，未确认时不删除
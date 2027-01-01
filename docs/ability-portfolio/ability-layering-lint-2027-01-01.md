# Pack → Ability 分层闸（静态）

- 生成时间：2027-01-01T13:22:56+08:00
- pack 数：49｜分类：`{'bundle': 26, 'ability': 8, 'solution': 15}`
- 能力目录：https://facet.finddatatech.cloud/api/abilities?pageSize=200（57 条）
- 违规：**{'R2': 16, 'R1': 15, 'R3': 13}**（fail 15 / warn 29 / unknown 0）

| 规则 | 含义 |
|---|---|
| R1 | solution 必须声明 `uses.abilities`，不许用内嵌 skills 顶替 |
| R2 | 混装包 skill 超阈值必须带拆分/退役计划 |
| R3 | 同一 skill 名不许出现两个包（能力应只在 Ability 层） |
| R4 | 声明的 ability 必须能在能力目录解析 |

## 违规明细

| 规则 | 严重度 | pack | 说明 |
|---|---|---|---|
| R2 | warn | 模型训练 | 混装 4 个 skill（阈值 3），需拆分或退役计划 |
| R1 | fail | 官网内容团队 | solution 没有 uses.abilities 声明（内嵌 6 个 skill） |
| R1 | fail | 视频内容团队 | solution 没有 uses.abilities 声明（内嵌 6 个 skill） |
| R2 | warn | 内容制作团队岗位包 | 混装 10 个 skill（阈值 3），需拆分或退役计划 |
| R1 | fail | 内容制作团队 | solution 没有 uses.abilities 声明（内嵌 10 个 skill） |
| R1 | fail | 投研晨会 | solution 没有 uses.abilities 声明（内嵌 3 个 skill） |
| R1 | fail | 柏讯 · 投研交易舱 | solution 没有 uses.abilities 声明（内嵌 0 个 skill） |
| R2 | warn | 柏讯 · 舆情与风险工作台 | 混装 7 个 skill（阈值 3），需拆分或退役计划 |
| R2 | warn | 柏讯 · 策略与事件分析工作台 | 混装 26 个 skill（阈值 3），需拆分或退役计划 |
| R2 | warn | 柏讯 · 数据自助分析 | 混装 19 个 skill（阈值 3），需拆分或退役计划 |
| R2 | warn | 文本引擎工作台 | 混装 7 个 skill（阈值 3），需拆分或退役计划 |
| R1 | fail | 识律政心监测团队 | solution 没有 uses.abilities 声明（内嵌 2 个 skill） |
| R2 | warn | 识律 · 法律自助 | 混装 9 个 skill（阈值 3），需拆分或退役计划 |
| R2 | warn | 内容创作工作台 | 混装 13 个 skill（阈值 3），需拆分或退役计划 |
| R2 | warn | 学习与技能工作台 | 混装 7 个 skill（阈值 3），需拆分或退役计划 |
| R1 | fail | 内容流水线 | solution 没有 uses.abilities 声明（内嵌 3 个 skill） |
| R1 | fail | Builder 建队队 | solution 没有 uses.abilities 声明（内嵌 0 个 skill） |
| R1 | fail | AI 公司 | solution 没有 uses.abilities 声明（内嵌 2 个 skill） |
| R2 | warn | 分身工坊 | 混装 4 个 skill（阈值 3），需拆分或退役计划 |
| R2 | warn | 识律控制台伴随助手 | 混装 4 个 skill（阈值 3），需拆分或退役计划 |
| R1 | fail | 晨报情报站 | solution 没有 uses.abilities 声明（内嵌 2 个 skill） |
| R1 | fail | 客服班组 | solution 没有 uses.abilities 声明（内嵌 2 个 skill） |
| R2 | warn | 谦面工作台 | 混装 11 个 skill（阈值 3），需拆分或退役计划 |
| R2 | warn | 启材 · 教与学工作台 | 混装 7 个 skill（阈值 3），需拆分或退役计划 |
| R2 | warn | 萬星 · 视频创作与发布工作台 | 混装 6 个 skill（阈值 3），需拆分或退役计划 |
| R2 | warn | 柏讯 · 政策传导工作台 | 混装 4 个 skill（阈值 3），需拆分或退役计划 |
| R1 | fail | 柏讯 · 模拟交易工作台 | solution 没有 uses.abilities 声明（内嵌 3 个 skill） |
| R1 | fail | 柏讯 · 商业分析工作台 | solution 没有 uses.abilities 声明（内嵌 37 个 skill） |
| R2 | warn | 识律 · 法律工作台 | 混装 18 个 skill（阈值 3），需拆分或退役计划 |
| R1 | fail | 蓝图构造师 | solution 没有 uses.abilities 声明（内嵌 2 个 skill） |
| R1 | fail | ERP 订单到收款团队 | solution 没有 uses.abilities 声明（内嵌 0 个 skill） |
| R3 | warn | 官网内容团队, 视频内容团队 | skill 'solution-catalog-attribution' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'content-evidence-ledger' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'marketing-material-gate' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'video-promo-playbook' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'deck-playbook' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'landing-page-playbook' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'doc-playbook' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'visual-design-playbook' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'article-playbook' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'content-review-checklist' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 内容制作团队岗位包, 内容制作团队 | skill 'content-voiceover-direction' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 识律 · 法律自助, 识律 · 法律工作台 | skill 'evidence-card-organizer' 在 2 个包里各存一份，应上收到 Ability 层 |
| R3 | warn | 识律 · 法律自助, 识律 · 法律工作台 | skill 'litigation-drafting' 在 2 个包里各存一份，应上收到 Ability 层 |

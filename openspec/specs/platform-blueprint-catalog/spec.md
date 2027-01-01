# platform-blueprint-catalog Specification

## Purpose
平台蓝图面：把「这个平台有什么、遵循什么原则、能借什么」补全为一份可机读的标准材料目录（catalog.json 的三种新物种），并给 tide 岗位一份消费协议，使客户用 tide 构建产品时 agent 能查到平台全部可复用能力与领域规则。

## Requirements

### Requirement: component 物种进 catalog

`catalog.json` SHALL 新增 `component` 物种，来源为 facet-components 的 capability-index：每个条目 SHALL 携带 `id`（`component:<id>`）、`canonical.brief`（组件 description）、`human`（至少 zh-CN 与 en；缺译如实计数不回填）、`whenToUse`（从 agent 指南提炼的适用场景）、`provenance`（source=`facet-components`，updatedAt=包版本）。条目数 SHALL 等于 capability-index 的 entries 数（当前 9）。

#### Scenario: 组件全量进目录

- **WHEN** 导出运行后检查 catalog.json
- **THEN** category=component 的条目数 == capability-index 条目数；每条 brief/whenToUse/provenance 非空

#### Scenario: capability-index 变更后同步

- **WHEN** facet-components 发布新版本且 capability-index 新增一个组件
- **THEN** 下次导出后 catalog.json 的 component 计数随之 +1（G1 计数对账覆盖此源）

### Requirement: domain 物种进 catalog

`catalog.json` SHALL 新增 `domain` 物种，来源为 16 域 domains.json：每条 SHALL 携带 `id`（`domain:<id>`）、`canonical.brief`（dossier.problem 的 en 或 zh 摘要）、`human`（域 label 五语按载荷实有）、`whenToUse`（tagline + access 语义）、`provenance`（source=`domain-catalog`，updatedAt=evidence.checked_at，缺失时如实标注 unknown）。仅 `visibility` 允许公开的域进入公开 catalog；internal 域 SHALL 被排除且计数注明。

#### Scenario: 公开域全量、内部域排除

- **WHEN** 导出运行后对比 domains.json
- **THEN** catalog 的 domain 条目 = visibility!="internal" 的域数；无 internal 域泄漏

#### Scenario: 证据时效随条目携带

- **WHEN** 检查某 domain 条目的 provenance.updatedAt
- **THEN** 等于该域 evidence.checked_at（超 24h 的旧证据不隐藏，读者可判时效）

### Requirement: capability 物种进 catalog

`catalog.json` SHALL 新增 `capability` 物种，来源为 `site-plaza/capability-domains.json` 的 12 能力轴：每条 SHALL 携带 `id`（`capability:<slug>`）、`canonical.brief`（summary.en）、`human`（labels 五语）、`whenToUse`（boundary 语义）、`provenance`（source=`capability-domains`）。`entry.kind=="internal"` 的能力 SHALL 保留（它们是平台对外叙事的一部分）但 MUST 在条目上标注 entry 为 internal。

#### Scenario: 十二能力轴全量

- **WHEN** 导出运行后检查 catalog.json
- **THEN** category=capability 的条目数 == capability-domains.json 的 domains 数（12）

### Requirement: 物种枚举与版本

`SUPPLY_SPECIES` SHALL 扩展为含 `component`、`domain`、`capability`；`SUPPLY_SPECIES_VERSION` 与 `CATEGORY_ENUM_VERSION` SHALL 各 bump 一版（沿用既有「新物种扩展枚举 + 版本 bump，不重载旧值」纪律）。`SEARCH_SPECIES` SHALL 含三新物种（跨物种搜索可达）。

#### Scenario: 版本可判

- **WHEN** 检查导出产物
- **THEN** categoryEnumVersion 已递增；catalog 的 schema 版本随 bump（旧客户端读旧版不受影响）

#### Scenario: 搜索覆盖新物种

- **WHEN** 对某组件名做跨物种搜索
- **THEN** component 物种的命中出现在结果里

### Requirement: 导出闸扩展到新物种

plaza-export 的三道闸 SHALL 对新物种生效：G1 计数对账（component/domain/capability 各自 vs 数据源集合相等）、G2 注释形状（brief/human/whenToUse/provenance 每条齐备）、G3 六 lint（自足/命名/一概念一词/输入-动作-输出/冷读三问/出处）。任一新物种条目缺形状 SHALL 使导出失败（非零退出、零产物）。

#### Scenario: 形状缺失即导出红

- **WHEN** fixture 里一个 component 条目缺 whenToUse
- **THEN** 导出非零退出并指名该条目

### Requirement: tide-platform-map 协议技能

`tide-coding-roles` pack SHALL 内联 `tide-platform-map` 技能（≤80 行）：教 worker 造产品前按判断表查四源——① `catalog.json`（材料/范式件/领域/能力轴，一个面全查）；② capability-index（需要组件 schema 与 agent 指南细节时读 npm 包）；③ 外部技能货架 API（`/api/extensions/external/search`，先搜、再确认、再安装；安装需 informed consent）；④ 任务目标仓自身。技能 SHALL 给出三个典型场景（造新界面 → component 物种；造数据产品 → domain 物种；找现成能力 → pack/skill/mcp 物种）与「查无则如实说没有，不许编造材料名」。

#### Scenario: 技能被岗位引用

- **WHEN** 检查 pack manifest
- **THEN** `skills[]` 含 tide-platform-map；`agents[tide-proposer].resources.skills` 与 `agents[tide-implementer].resources.skills` 均含该引用

#### Scenario: 场景判断表可执行

- **WHEN** 按技能给「造一个新管理界面」场景走一遍
- **THEN** 技能指出的查询顺序是先 catalog component 物种、再 capability-index 取 schema、最后 npm 指南，三步命令可复制执行

### Requirement: 真实数据验收

验收 SHALL 以真实导出为判据：跑一次导出（fixture 或 live base），`catalog.json` 计数从 1072 增至至少 1072+9+16(公开域)+12；三个新物种的抽样条目（各 ≥1 条）形状齐备；skill 的四源查询至少两源有可复现命令与真实输出（notes 留档）。MUST NOT 以单测绿代替真导出。

#### Scenario: 计数与抽样可判

- **WHEN** 对照导出的 counts 与三源文件计数
- **THEN** 新物种计数逐项相等；抽样条目形状齐备

#### Scenario: 技能真查过一次

- **WHEN** 用一个客户场景（如「构建一个带筛选列表的管理页」）按技能查询
- **THEN** catalog component 物种与 capability-index 均给出真实命中，命令与输出摘录进 notes

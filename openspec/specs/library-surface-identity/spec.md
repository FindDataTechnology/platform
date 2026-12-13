# library-surface-identity Specification

## Purpose
TBD - created by archiving change clarify-library-surfaces. Update Purpose after archive.

## Requirements

### Requirement: 知识家族条目自述定位

侧栏「知识」家族内的三个条目——资料库 / 成果 / 记忆——SHALL 各自携带一行定位副标题，说明它在智能体工作流中的角色（输入 / 输出 / 记忆），使新人不必进入页面即可区分三者。定位副标题 SHALL 由 i18n 解析，随语言切换；条目的 label 文本、slug、路由与家族分组 MUST NOT 因此改变。

#### Scenario: 三个条目各自带定位行

- **WHEN** 用户展开侧栏「知识」家族
- **THEN** 资料库、成果、记忆三个条目各显示一行定位副标题，分别表达「交给智能体的资料 / 智能体产出的成果 / 智能体记住的事」
- **AND** 三个条目的 label 仍分别为 资料库 / 成果 / 记忆（或其当前 locale 对应文案）

#### Scenario: 副标题不改变导航契约

- **WHEN** 在任一 locale 下渲染知识家族
- **THEN** 三个条目的 slug（`knowledge`/`resources`/`memory`）、路由、testid 与家族归属均与改动前一致
- **AND** 副标题缺失（i18n 未提供）时条目本身仍可正常渲染与点击

### Requirement: 页头用一句人话说清面是什么

资料库 / 成果 / 记忆三个页面 SHALL 在页头提供一句定位说明，指明该面在智能体工作流中的作用。资料库页头的 subtitle SHALL 既含定位句也含既有计数（不得只余计数）；成果与记忆页头的 subtitle SHALL 含定位句。页头标题层级（`PageShell`）SHALL 保持既有结构，定位句 MUST NOT 抢占标题的第一阅读位。

#### Scenario: 资料库页头既有定位也保留计数

- **WHEN** 用户打开 `/knowledge`
- **THEN** 页头 subtitle 显示定位句与文档计数两者，而非仅文档计数

#### Scenario: 空库时页头仍自述

- **WHEN** 库中尚无任何文档或知识页
- **THEN** 页头仍显示该面的定位说明，不因数据为空而退化为空白

### Requirement: 术语人话优先、术语降为副标

知识页面向用户呈现的概念术语 SHALL 以人话主标呈现，原始术语保留为副标、tooltip 或次要位置，供懂行的人查阅。具体映射 SHALL 至少覆盖：OKF Wiki→知识页、信任档（`unverified`/`machine-confirmed`/`human-reviewed`）→未审核/机器确认/人工审核、`space`→分组、`concept id`→页面路径。任何术语 MUST NOT 以未加解释的形式单独占据首屏主阅读位。

#### Scenario: 信任档以人话显示

- **WHEN** 概念列表或编辑器展示某页的信任档
- **THEN** 显示为「未审核 / 机器确认 / 人工审核」等人类可读文案，而非 `unverified` 等原始枚举

#### Scenario: 术语仍可查

- **WHEN** 用户对某个术语的原始名称有疑问
- **THEN** 能经副标或 tooltip 看到原始术语（如 OKF v0.3、trust tier、space、concept id）

### Requirement: 空态教学化，说清是什么并给出下一步

三个知识面的空态 SHALL 以说明该面是什么 + 提供可执行的下一步动作呈现，MUST NOT 退化为「暂无数据」或仅一句祈使（如「选择或新建一个知识页」）。知识页空态 SHALL 至少提供两条入口（从现有文档创建 / 新建空白页）；成果与记忆空态 SHALL 说明该面会如何被填充并给出触发方式。

#### Scenario: 知识页为空时给出两条路

- **WHEN** 库中尚无任何知识页
- **THEN** 空态说明「知识页是什么」并提供「从文档创建」与「新建空白页」两条可点击入口

#### Scenario: 空态不遮数据

- **WHEN** 某个面确有数据
- **THEN** 空态不出现；空态仅在确实无数据时展示

### Requirement: help 对三面给出正确对照

帮助面板 SHALL 用一句人话说明 资料库 / 成果 / 记忆 各自是什么、区别在哪，并 SHALL 修正既有只描述「文档集合」而遗漏知识页的 `help.concepts.knowledge` 文案，使对照覆盖该面的两半（文档与知识页）。

#### Scenario: help 能区分三面

- **WHEN** 用户打开帮助面板的「这是什么」区域
- **THEN** 看到分别描述资料库、成果、记忆的三行对照，能据此区分三者

#### Scenario: help 不再只讲文档

- **WHEN** 用户阅读关于「资料库」的 help 文案
- **THEN** 文案同时说明它包含文档与知识页两类内容，而非只讲文档集合

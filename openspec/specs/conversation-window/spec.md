# conversation-window Specification

## Purpose
定义唯一的外对话窗口：任一站点、任一嵌入形态下都用同一呈现与同一会话语义，宿主只注入身份、额度与主题。

## Requirements

### Requirement: 对外窗口共用同一 ChatKit 与回合模型

所有对外窗口 SHALL 由同一个发布版 ChatKit 渲染，并只消费 `conversation-contract` 的 turn/block 模型。宿主 MUST NOT 自带第二套气泡、流式指示、Markdown 或问询/提案卡。

#### Scenario: 同一回合跨窗同形
- **WHEN** 同一 agent 的同一条回答出现在萬星站内、嵌入件与线路官网副驾
- **THEN** 回合结构、活动组、工具/问询/提案卡与流式指示一致，仅强调色与宿主栏不同

#### Scenario: 新宿主不新画窗口
- **WHEN** 一条新线接入对外副驾
- **THEN** 它只挂发布包并注入配置，MUST NOT 新增窗口实现

### Requirement: WindowSession 信封由宿主注入

窗口 SHALL 通过注入的 `WindowSession` 获得 placement、identityKind、quotaSource/trialEligible、theme 与宿主栏；MUST NOT 自行推断或伪造。额度不可得时 SHALL 如实显示不可用，MUST NOT 显示假余额。

#### Scenario: 匿名访客可见额度与升级
- **WHEN** 匿名访客打开某线副驾
- **THEN** 显示当日剩余试用额度与档位，并提供登录升级

#### Scenario: 额度不可得不伪造
- **WHEN** 宿主拿不到额度读数
- **THEN** 显示「额度不可用」而不是 0 或旧值

### Requirement: 一个主题机制

窗口 SHALL 以语义 token 取色，宿主只注入 token 值；暗色 SHALL 只由 `color-scheme`/系统或宿主显式主题决定。MUST NOT 由 URL 参数或组件内开关另行决定暗色。

#### Scenario: 各线强调色不同、结构相同
- **WHEN** 两条产品线窗口并排
- **THEN** 强调色不同，结构与字号一致

#### Scenario: 嵌入件随宿主暗色
- **WHEN** 宿主处于暗色
- **THEN** 嵌入窗口随之暗色，无需额外参数

### Requirement: loader 协议不变，窗口实现可替换

萬星 loader 的 postMessage 握手、身份递送、上下文与意图白名单 SHALL 保持；内部换成 ChatKit MUST NOT 要求宿主改代码。未绑定/暂停/关闭时 SHALL 零注入。

#### Scenario: 宿主零改动升级
- **WHEN** 外窗升级到 ChatKit
- **THEN** 已挂 loader 的站点无需改代码，行为与绑定不变

#### Scenario: 未绑定不留死卡
- **WHEN** 某线无可解析绑定
- **THEN** 页面不出现启动器或空面板

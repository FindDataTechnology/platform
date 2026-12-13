# tide-human-board delta

## ADDED Requirements

### Requirement: 多 pack 看板总览

谦面宿主 SHALL 提供一个看板总览视图，列出本机已安装且 manifest 声明了 dashboard 段的 pack，每个 pack 一组（含 packId、版本、名称与「打开看板」入口）；tide 自身的人工看板（attention/stories/activity）与 pack 来源的看板 MUST 分块呈现并各自标明来源。

#### Scenario: 三个 pack 三块看板

- **WHEN** 本机装了 3 个各自声明 dashboard 段的 pack 并打开看板总览
- **THEN** 出现 3 组，按 pack 分组，总数精确等于「已安装且声明了 dashboard」的 pack 数

#### Scenario: 来源可区分

- **WHEN** 查看总览中的任一看板入口
- **THEN** 能标明其来源（packId 或 tide 人工看板），两类不混列

#### Scenario: 负例——两块 pack 看板必须两块都在、且不串组

- **WHEN** 两个 pack 各自声明看板并都已安装，打开看板总览
- **THEN** 总览同时列出两块（各自可点入、各自标 packId），不是只显示一块；任何一块的内容不包含另一 pack 的数据；把 tide 人工看板换个标题冒充 pack 看板判为不满足

#### Scenario: 装卸跟随

- **WHEN** 安装或卸载一个带看板的 pack 后刷新总览
- **THEN** 入口随之增减，宿主无需改代码或发版

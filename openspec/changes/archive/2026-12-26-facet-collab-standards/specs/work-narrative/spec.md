## ADDED Requirements

### Requirement: 标准叙事类型与注册表生效版本解析

Work Narrative MUST 支持 `standard` 类型（narrativeId 前缀 `standard:`、标签 `标准`、持久化 CHECK 约束兼容已有表迁移），并 MUST 在上下文包构建/加载中支持注入标准目录，将叙事引用的标准解析为目录 active 且 effective 的版本；未批准或非生效版本 MUST NOT 进入上下文包的 `standards` 列表。

#### Scenario: standard kind 可保存并解析到目录生效版本
- **WHEN** 在既有 work_narratives 表上写入 kind=`standard` 叙事，并用标准目录构建包含未批准版本引用的上下文包
- **THEN** 写入成功且叙事可通过 `standard:` 前缀查询；上下文包 standards 只包含目录 active effective 版本；批准切换 active_version 后重新加载上下文包解析到新版本
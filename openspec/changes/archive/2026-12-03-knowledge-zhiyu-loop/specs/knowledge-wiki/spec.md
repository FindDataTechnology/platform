# Spec Delta

## ADDED Requirements

### Requirement: 人可直接检索概念

系统 SHALL 提供面向人的概念检索读面，返回与智能体检索同形的结果：命中携带概念 id、标题、摘要，以及 `trust`、`stale`、`supersededBy`、`scope` 等提示；废弃概念 SHALL 解析到替代页而不是把废弃正文当当前答案。结果 SHALL 按调用者受众过滤，信任档与过期只作提示，MUST NOT 据此拒绝本已被授权读取的页面。

#### Scenario: 人检索得到同形命中

- **WHEN** 一个人在知识页面检索包含某概念的查询
- **THEN** 结果返回该概念 id、标题、摘要及其信任档与过期提示

#### Scenario: 废弃命中指向替代页

- **WHEN** 查询命中一个带替代页的废弃概念
- **THEN** 结果指向替代概念而不是展示废弃正文

#### Scenario: 低信任页仍可检索

- **WHEN** 一个未审核概念命中查询
- **THEN** 它出现在结果中并标注为未审核，不被隐藏

# Spec Delta

## ADDED Requirements

### Requirement: AI 起草是常驻多轮构建对话

工作室的 AI 起草 SHALL 以常驻对话进行，支持多轮细化；每轮产物 SHALL 是可逐字段采用的结构化草稿。既有「采用前不写入、逐字段评审、provenance」要求 MUST 对每一轮同样成立。

#### Scenario: 多轮细化后采用
- **WHEN** 用户经两轮对话细化一份草稿后逐字段采用
- **THEN** 采用行为与本 change 前一致（只写选中字段），provenance 记录 AI 来源

#### Scenario: 起草桥的鉴权与白名单不变
- **WHEN** 构建对话调用起草工具
- **THEN** 仍经既有鉴权 HTTP 桥与工具白名单，白名单外工具被拒

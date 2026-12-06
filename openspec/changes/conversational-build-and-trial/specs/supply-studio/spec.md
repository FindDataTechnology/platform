# Spec Delta

## ADDED Requirements

### Requirement: 创建面的构建入口是对话而非单次按钮

供给域创建面 SHALL 以构建对话作为 AI 起草入口，支持多轮细化与逐字段采用；空态 SHALL 以「让 AI 起草」为主行动、手工创建为次行动。单次 prompt 的起草路径 MUST 作为对话的其中一轮存在，MUST NOT 另留一条平行入口。

#### Scenario: 创建面进入构建对话
- **WHEN** 用户在创建面点击「AI 起草」
- **THEN** 打开构建对话而非只弹出一个单次输入框

#### Scenario: 同一草稿可继续追问
- **WHEN** 用户在得到首轮草稿后继续提出修改
- **THEN** 对话在该草稿上细化，采用门与 provenance 保持不变

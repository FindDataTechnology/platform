# Spec Delta

## MODIFIED Requirements

### Requirement: 人终审晋升与 lineage 留痕

> 标题沿用既有 requirement 名（MODIFIED 必须对位），实际语义已扩为「独立判定或人任一可触发」。

「过门」候选 SHALL 进入待确认面。晋升 SHALL 由下列任一主体触发：

- 一个通过了独立性判定的裁决者（独立性图成立，且该裁决者不是候选的提议者）；
- 人类主体。

晋升 SHALL 经既有 custom_skills 写入路径写入，并在**同一动作内**物化落盘——晋升动作返回成功时，
物化目录 SHALL 已含该技能，SHALL NOT 依赖重启、下一次 CRUD 或任何异步广播。物化失败 SHALL
使晋升整体失败并如实返回原因，MUST NOT 留下「库里有、盘上没有、状态显示已晋升」的记录。

驳回即终结（留审计，不可复活——重新提议是新候选）。`supersedes` 候选晋升时 SHALL 在被取代 skill
上记录 lineage（被谁、何时、依据哪份评测），旧正文保留可溯；lineage SHALL 呈现在技能详情。
晋升/驳回 SHALL 逐条留审计（谁、何时、依据哪份评测报告、独立性结论）。

#### Scenario: 接受即热载

- **WHEN** 一个过门候选被晋升（由人或由独立判定的裁决者）
- **THEN** custom_skills 新增该技能且物化目录同刻出现该技能文件，下一个回合工具面即可用，全程零重启

#### Scenario: 物化失败使晋升失败

- **WHEN** 晋升写入 custom_skills 成功但技能文件写出失败
- **THEN** 该次晋升整体返回失败并带原因，候选不停留在「已晋升」，下一轮可重试

#### Scenario: 提议者不得晋升自己的候选

- **WHEN** 一个候选的提议者试图以独立判定主体的身份晋升它
- **THEN** 服务端拒绝，理由是独立性不成立（提案者与裁决者同一坐标）

#### Scenario: supersedes 晋升留 lineage

- **WHEN** 一个标记 supersedes 的候选被接受
- **THEN** 旧 skill 标注被取代（指向新技能与评测报告），新技能生效，旧正文仍可查

#### Scenario: 驳回即终结

- **WHEN** 主人驳回一个过门候选
- **THEN** 候选终结留审计，不再出现在待确认面；同主题新路径须重新提议

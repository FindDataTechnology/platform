# tide-skill-suite Specification

## Purpose
TBD - created by archiving change tide-skill-suite. Update Purpose after archive.

## Requirements

### Requirement: 岗位对话面

系统 SHALL 提供与特定岗位的对话入口：`tide role list`（岗位表，含当前
harness/model 与可用工具面）、`tide role open <role> [--change <id>]`（开带
岗位 persona 的会话；`--change` 时注入该 change 的计划与 gate 状态作为上下文）、
`tide role chat <role> "…"`（续聊最近会话）。会话 SHALL 落台账（role/change/
sessionId/turns）并在看板可见。参数缺省 SHALL 报可行动的用法错误，MUST NOT
静默起一个无 persona 的裸会话。

#### Scenario: 带上下文的岗位会话

- **WHEN** 用户执行 `tide role open proposer --change video-creation-blueprint`
- **THEN** 会话开场即携带 proposer 岗位 persona 与该 change 的 tasks/gate 摘要
- **AND** role_sessions 表新增一行（role=proposer, change=<id>）

#### Scenario: 未知岗位拒收（负例）

- **WHEN** 用户执行 `tide role open not-a-role`
- **THEN** 命令退出非零并列出合法岗位集
- **AND** 不产生任何会话或台账行

### Requirement: 调研与蓝图管理（explore stance）

系统 SHALL 提供 `tide-explore` skill：探索态（不实现代码），覆盖领域调研、
蓝图共创、蓝图落盘（product-blueprints/<domain>.yaml，扩展现有 schema）、
既有蓝图修改四条路径。写入任何蓝图文件前 MUST 向用户复述拟改内容并获确认。
产出的蓝图 MUST 通过 `node scripts/check-product-blueprint.mjs --strict`（判红源；`tide blueprint audit` 只做
豁免清单展示，不承担判红——2026-12-14 review 实测两命令语义不同）；条目缺 acceptance 判据或判据
不可在真实数据上触发（criterion-must-fire-on-real-data）时 check-product-blueprint 判红并点名条目。

#### Scenario: 空领域调研出蓝图

- **WHEN** 用户对一个无蓝图领域发起 explore 并完成对话
- **THEN** 产出合法 product-blueprints/<domain>.yaml，`check-product-blueprint --strict` 通过
- **AND** 蓝图条目均含可触发的 acceptance 判据

#### Scenario: 无判据条目 audit 红（负例）

- **WHEN** 蓝图中存在无 acceptance 的 story
- **THEN** check-product-blueprint 判红并点名该条目（负例对照：tide blueprint audit 对该形态返回 0，不承担判红）
- **AND** explore skill 不得宣称「蓝图完成」

### Requirement: 全流程管控 skill

系统 SHALL 提供 `tide-flow` skill 编排七步（澄清→调研→蓝图→提案→dispatch→
验收合并→归档），每步给出可直接执行的命令与关键节点的人拍板标记；流程状态
SHALL 落 flow state 文件，中断后可续跑且不丢步。

#### Scenario: 中断续跑

- **WHEN** 一个 tide-flow 流程在 dispatch 步中断
- **THEN** 重新进入时从 flow state 恢复至 dispatch 步，已完成步骤不重做
- **AND** 关键节点（蓝图定稿/提案范围/合并放行）的拍板记录保留在 state 中

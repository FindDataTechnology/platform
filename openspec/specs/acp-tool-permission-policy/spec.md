# acp-tool-permission-policy Specification

## Purpose
TBD - created by archiving change acp-readonly-role-tool-face. Update Purpose after archive.

## Requirements

### Requirement: 逐岗内置工具面档位可声明

agent 的 `resources` MAY 声明 `toolFace`，取值为 `orchestrate` / `docs` / `code` / `review` / `verify` / `merge`。声明后，ACP 宿主 SHALL 在工作台物化该档位对应的内置工具权限规则；未声明时 SHALL 保持既有行为，MUST NOT 静默改成只读。声明了档位但目标 harness 没有设置文件落点、规则生成失败或规则无法解析时，物化 SHALL fail-loud 并点名岗位与档位，MUST NOT 以“配置了限制”冒充“限制已生效”。

#### Scenario: 声明了就被物化

- **WHEN** 一个 agent 声明 `resources.toolFace=review`
- **THEN** 其 ACP 工作台的 `.claude/settings.json` 含该档位的 allow/deny 规则，读面记录 `toolFace=review`

#### Scenario: 没声明不静默改面

- **WHEN** 一个 agent 没有声明 `resources.toolFace`
- **THEN** 其内置工具面保持该 harness 的 legacy 行为，不自动套用只读档

#### Scenario: 声明了但落不了规则

- **WHEN** 声明的档位在目标 harness 上没有设置文件落点，或规则生成/解析失败
- **THEN** 物化 fail-loud，点名岗位与档位，不启动一个“以为被限制、实际全量”的 session

### Requirement: 档位规则按岗位固定

每个档位 SHALL 产生固定的内置工具 allow/deny 集合，不得由 persona 文字自行解释：`orchestrate` 禁编辑与 push；`docs` 只允许写 `openspec/changes/**`；`review`/`verify` 禁编辑与 push；`merge` 禁编辑但允许 merge/push；`code` 保持完整代码面。

#### Scenario: 审核岗不能改代码

- **WHEN** 一个 `toolFace=review` 的 ACP 岗位尝试 `Edit`、`Write`、`NotebookEdit` 或 `git push`
- **THEN** 每个动作都被拒绝并留下可读记录；`git diff` 与 CI 读取仍可用

#### Scenario: 提案岗只能写 change

- **WHEN** 一个 `toolFace=docs` 的岗位写 `openspec/changes/<name>/proposal.md`
- **THEN** 写入成功；同一岗位写 `src/app.js` 被拒绝

#### Scenario: 调度岗不写代码

- **WHEN** 一个 `toolFace=orchestrate` 的岗位启动
- **THEN** `Edit`/`Write`/`NotebookEdit` 与 `git push` 被拒绝，读文件与只读 git/openspec 可用

#### Scenario: 主理人可合并但不可改代码

- **WHEN** 一个 `toolFace=merge` 的岗位启动
- **THEN** `git merge`/`git push` 可用，`Edit`/`Write` 被拒绝

#### Scenario: 实施岗保持完整代码面

- **WHEN** 一个 `toolFace=code` 的岗位启动
- **THEN** `Edit`/`Write`/`Bash` 不被这些档位规则额外拒绝

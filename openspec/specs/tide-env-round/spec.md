# tide-env-round Specification

## Purpose
环境门尾巴（真机/CI/独立仓类验收项）的独立重派闭环：gate 判 env_gated_pending 后，用户 SHALL 有只补尾巴、不重跑 codeable 的命令，且尾巴清单在 wave 关闭后仍可查、可追溯。

## Requirements

### Requirement: env_gated_pending 尾巴可单独重派

`tide env-round <taskId>` SHALL 只重派该任务的 env-gated 尾巴（分类器给出的 environment 类验收项），MUST NOT 重跑该 change 已验证的 codeable 部分。重派产生的新任务 SHALL 携带 `parentTaskId` 指回原任务，台账可追溯。重派完成后 SHALL 对整个 change 重评 gate：尾巴现在可验时 verdict 可升 `pass`，MUST NOT 因尾巴曾 pending 而永久锁死在 env_gated_pending。

#### Scenario: codeable 已过、尾巴没跑
- **WHEN** 用户对一个 gate=env_gated_pending 的任务执行 `tide env-round <taskId>`，随后环境轮完成
- **THEN** 仅环境类尾巴被重新派发执行，codeable 部分零重跑；重评后 gate 升为 pass（或如实报告仍缺哪条尾巴）

#### Scenario: 尾巴重派后仍缺
- **WHEN** 环境轮完成但某条尾巴仍无法验证（设备仍不可达等）
- **THEN** 任务保持 env_gated_pending 且报告具体缺哪条，MUST NOT 记 pass、也不得静默丢任务

### Requirement: 尾巴清单随 wave 生命周期可查

wave 关闭时，env-gated 尾巴清单（taskId + 尾巴文本）SHALL 写入台账并经 `tide status --json` 的 `envGatedTails` 暴露。清单 MUST 在 wave 关闭后仍然可查（不得随 wave 关闭而丢失）。

#### Scenario: wave 关闭后查尾巴
- **WHEN** 一轮 backlog 以 exit 4 结束、wave 已关闭，用户执行 `tide status --json`
- **THEN** 输出包含 envGatedTails，逐条列出 taskId 与尾巴文本，无需翻日志或凭记忆

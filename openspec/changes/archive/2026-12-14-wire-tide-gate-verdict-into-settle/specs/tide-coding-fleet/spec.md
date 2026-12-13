# Spec Delta

## MODIFIED Requirements

### Requirement: 完成判据

一条 change 或被拆分出的任务被标记为完成 MUST 经确定性 gate 求值产生（`verdict: "pass"`），同时满足：CI 绿（公开仓真实 CI 结果）、acceptance 打到真实判点（探针/端点/日志证据）、文件白名单未越界、`openspec validate --strict` 通过；四项任一 `unknown` MUST NOT 折算为完成。执行者（实施岗 / 验证岗 / worker）MUST NOT 自证完成——其回合正常结束只把任务推进到 `ready`（跑完未验）。本机绿测试 MUST NOT 计为完成。

#### Scenario: 仅本地测试不得标记完成

- **WHEN** 实施岗或验证岗仅提供本机单文件测试结果
- **THEN** 该 change MUST 保持 `ready` 状态，不得进入 `merged`

#### Scenario: 完成经 gate 求值

- **WHEN** 任务四项判据在本机与真实 CI 上全部 `pass` 且经 gate 求值
- **THEN** 任务转为 `done`，证据包记录四项检查各自的真实裁决

#### Scenario: 判不出不得完成

- **WHEN** 任一判据返回 `unknown`（如 CI 探针未接线、验收文件不可读）
- **THEN** 任务 MUST 停在 `ready` 并记录 `unknown` 原因，MUST NOT 置为完成

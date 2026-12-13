# role-dispatch-contract Specification

## Purpose
TBD - created by archiving change role-dispatch-by-default. Update Purpose after archive.

## Requirements

### Requirement: 验收证据 SHALL 记录产出角色
tide 的 task 验收证据（task.gate event / notes）MUST 携带 `byRole` 字段，取值 implementer | verifier | coordinator。

#### Scenario: 协调者代跑被标记
- **WHEN** 主会话（非角色派发）产出验收证据
- **THEN** 该证据 byRole MUST 为 coordinator，且可被合规探针识别

### Requirement: 真实 CI/真机验收 MUST 由验证岗产出
一条 change 的 task 若其验收涉及真实 CI、真机或 acceptance 探针，其验收证据的 byRole MUST 为 verifier，除非存在显式的 coordinator-override 记录（带理由）。

#### Scenario: 本地测试冒充验收被拒
- **WHEN** 一条 done 的 change 验收证据 byRole=coordinator 且无 override
- **THEN** 合规探针 MUST exit 1 并点名该 change

#### Scenario: 验证岗证据满足闸
- **WHEN** 同一 change 经 --role verifier 派发产出证据（byRole=verifier）
- **THEN** 合规探针 exit 0

#### Scenario: override 无理由不算放行
- **WHEN** 一条 done 的 change 验收证据 byRole=coordinator 且打了 override 标记、但没写理由
- **THEN** 合规探针 MUST 仍 exit 1（override 不成立），输出点明「override 缺理由」

# tide-ci-reader-coverage Specification

## Purpose
TBD - created by archiving change tide-reader-env-gated-coverage. Update Purpose after archive.

## Requirements

### Requirement: reader 重判覆盖 env_gated_pending

`tide-ci-reader` 批量重判的取数 SHALL 包含「最新 task.gate 判词为
env_gated_pending 的 ready 卡」，与该卡尾巴段是否环境门无关。重判 MUST 沿用
gate 四态判定（不新增第五种结果）；仍缺尾巴时保持 env_gated_pending 并点名。

#### Scenario: env_gated_pending 卡的 ci 转绿后被重判
- **WHEN** 一张 env_gated_pending 卡所依赖的 CI 判据在快照转绿后已可推进
- **THEN** 读者在下一轮把它纳入重判并写入新 verdict

#### Scenario: 仍是环境尾巴的卡不被洗绿（负例）
- **WHEN** env_gated_pending 卡的尾巴确实是环境门且证据仍缺
- **THEN** 重判后仍是 env_gated_pending，reason 点名缺哪条

#### Scenario: 既有 ci-missing 路径不变
- **WHEN** 一张普通 ready 卡缺 ci 判据
- **THEN** 重判行为与改动前逐字节一致

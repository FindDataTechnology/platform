# tide-legacy-card

## ADDED Requirements

### Requirement: 分卡生效后 legacy 整 change 卡必须退役

台账中 task_id 恰为 `bl-<changeId>`（无 `--N` 后缀）且其 change 已存在
`bl-<changeId>--*` 分卡行的卡 SHALL 被 `tide inspect --apply` 转为 `cancelled` 并
写 `task.legacy_card_superseded` 事件（载荷含兄弟分卡 id）；drive 的 pool 规划
MUST NOT 把满足同一判据的卡当作活卡。无分卡行的 change 的 legacy 卡 MUST NOT
被退役。

#### Scenario: 存量退役（正例）
- **WHEN** edge-entry-multi-live 有 legacy 卡与分卡行并存
- **THEN** inspect --apply 后 legacy 卡为 cancelled，事件载明替代它的分卡

#### Scenario: drive 不再拉起（正例）
- **WHEN** 同一判据在 pool 轮成立
- **THEN** 该 change 的 legacy 卡不入活卡集合，lane 不为它启动

#### Scenario: 无分卡的整 change 卡不动（负例）
- **WHEN** change 只有 legacy 卡、没有 tasks.yaml 分卡行
- **THEN** 卡保持原状态

#### Scenario: 全部兄弟 done 后仍退役（负例的正例化）
- **WHEN** 分卡行全部 done，legacy 卡仍 ready
- **THEN** 它同样 supersede——它追的是旧交付形态，新事实以分卡行为准

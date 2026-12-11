# Spec Delta

## ADDED Requirements

### Requirement: init 扫仓产草稿

CLI SHALL 提供 `init` 子命令：对一个目标仓（对远端 main，不信本地树）扫描真实缺口，产出一份蓝图草稿与一批 OpenSpec change 草稿；输出 SHALL 经既有校验链（`openspec validate --strict` 与 `fleet-blueprint-studio` 的蓝图校验），未过 SHALL NOT 交付。

#### Scenario: 产出一批过校验的草稿

- **WHEN** 对一个真实仓执行 `facet init`
- **THEN** 产出的 change 草稿过 `--strict`、蓝图草稿过既有蓝图校验链，未过则不交付

#### Scenario: 负例——对本地树而非远端 main 判定即违约

- **WHEN** `init` 以本地工作树（可能落后远端）为真相判定缺口
- **THEN** 判定违约

### Requirement: init 不越权落地

`init` SHALL 只产出草稿，SHALL NOT 直接批准、铸造、上架或实例化；落地 MUST 走 `fleet-blueprint-studio` 的既有六段产线（批准/铸造/上架/试跑）。

#### Scenario: 只产草稿不落地

- **WHEN** `facet init` 完成
- **THEN** 市场上不出现新包、实例化路径不出现新集群，只有草稿

#### Scenario: 负例——CLI 直接上架即违约

- **WHEN** `init` 直接把产物上架到市场或铸造
- **THEN** 判定越权

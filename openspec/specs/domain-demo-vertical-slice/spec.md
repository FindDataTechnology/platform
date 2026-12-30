# domain-demo-vertical-slice Specification

## Purpose
TBD - created by archiving change onboard-commitment-market-solution. Update Purpose after archive.

## Requirements

### Requirement: 追加型账本的写入演示必须可清账或只读

当演示向追加型账本（承诺/裁决/审计）写入时，SHALL 使用可清账的演示命名空间（独立 DB/tenant/instance）或保持只读；MUST NOT 向生产账本写演示数据，MUST NOT 以删除生产记录作为复位。没有清账路径的写入演示 MUST NOT 被标为可试。

#### Scenario: 写入演示直接写生产账本

- **WHEN** 某演示调用 `create_commitment` 或 `record_verdict` 写入生产登记账
- **THEN** 该演示不得被标为可试，并点名它写入了生产账本

#### Scenario: 用删除记录当复位

- **WHEN** 某演示的 `reset` 是删除本轮写入的裁决或承诺记录
- **THEN** 机检判红，理由写明「删除记录会毁掉凭证链，不是复位」

#### Scenario: 只读演示不要求复位

- **WHEN** 演示只读取种子承诺与裁决，不产生写入
- **THEN** 不要求 `demo_account` 或 `reset`，但仍须显示来源与 `as_of`

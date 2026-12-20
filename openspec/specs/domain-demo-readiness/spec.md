# domain-demo-readiness Specification

## Purpose
TBD - created by archiving change onboard-commitment-market-solution. Update Purpose after archive.

## Requirements

### Requirement: 方案探针必须覆盖声明的工具链

当领域方案声明多个 MCP server 时，探针 SHALL 对每个 server 至少调用一个工具并记录读数；缺一个 SHALL 判该领域失败并点名 server，MUST NOT 以其它 server 通过代替。失败分类 MUST 区分工具缺失、凭据不可用、上游不可达。

#### Scenario: 六个 server 只探了一个

- **WHEN** 方案声明六个 MCP server 而探针只调用其中一个
- **THEN** 该领域判失败并点名未覆盖的五个 server

#### Scenario: 凭据不可用

- **WHEN** 探针拿不到网关凭据而无法调用任一工具
- **THEN** 判「判不出」并写明凭据不可用，MUST NOT 当作通过

#### Scenario: 一个 server 通过、另一个失败

- **WHEN** 探针覆盖了全部 server，其中一个返回工具缺失
- **THEN** 该领域判失败并点名失败的 server，不因其它 server 通过而读作可试

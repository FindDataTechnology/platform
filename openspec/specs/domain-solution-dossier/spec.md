# domain-solution-dossier Specification

## Purpose
TBD - created by archiving change onboard-commitment-market-solution. Update Purpose after archive.

## Requirements

### Requirement: 套装 MCP 依赖必须闭合

领域绑定的每个套装 SHALL 解析到其 manifest 的 `mcpServers[]`；每个 server MUST 在 live registry 在册且 enabled，每个 `allowTools` MUST 在该 server 的 commercial 工具面内。缺一 SHALL 判不一致并点名领域、套装、server、tool。market 或 registry 不可达 SHALL 判「判不出」，MUST NOT 当作一致。

#### Scenario: 套装声明了未上牌的 server

- **WHEN** 某领域绑定的套装 manifest 含 `registryName: "fd-commitment-registry"` 而 live registry 没有该 server
- **THEN** 校验判不一致并点名该领域、套装与 server

#### Scenario: allowTools 含非 commercial 工具

- **WHEN** 某套装声明某工具而该 server 的工具面里该工具不是 `commercial`
- **THEN** 校验判不一致并点名该领域、套装与工具

#### Scenario: registry 不可达

- **WHEN** 校验无法连接 live registry
- **THEN** 退出码表示「判不出」，MUST NOT 把任何领域标成一致或漂移

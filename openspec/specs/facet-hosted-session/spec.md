# facet-hosted-session Specification

## Purpose
FACET 云的托管会话端点：让浏览器与远端 harness 能起一个会话、跑流式回合、停止会话，执行引擎与本地 CLI 同源于内核会话运行层。它是内核之上的可选托管层，BYOK provider 可客户端透传且不落库；平台通道只是可选便捷项。

## Requirements

### Requirement: 托管会话端点与本地同源

托管端点 SHALL 用内核会话运行层执行会话，SHALL NOT 另建一套执行路径；同一 pack 在本地 `facet chat` 与托管端点 SHALL 行为一致（同一 adapter 契约、同一 stopReason 收敛）。

#### Scenario: 同一轮在两处一致

- **WHEN** 同一 pack 同一 provider 分别在本地 CLI 与托管端点各跑一轮
- **THEN** 两者产出的回合结构一致，执行都经内核会话运行层

#### Scenario: 负例——托管自建执行路径即违约

- **WHEN** 托管端点绕过内核会话运行层、自起一套进程驱动
- **THEN** 判定违约

### Requirement: BYOK provider 客户端透传且不落库

托管端点 SHALL 接受请求携带的用户 provider（baseUrl + apiKey + model）并仅用于该会话；SHALL NOT 持久化、SHALL NOT 用于其他用户或后续会话；未携带时 SHALL 回落到该用户已登录的平台通道。

#### Scenario: 透传生效

- **WHEN** 请求带用户 BYOK provider
- **THEN** 该会话模型调用走该 base url + key，会话结束后不留下该凭证

#### Scenario: 无透传回退平台通道

- **WHEN** 请求未带 provider 且用户已登录平台
- **THEN** 会话走该用户的平台（词元）通道，并计量

### Requirement: 托管是可选层，不是开核前置

托管端点 SHALL NOT 成为内核或本地宿主的可用性前置；离线环境或无托管的本地 `facet chat` SHALL 完整可用。

#### Scenario: 离线本地仍可用

- **WHEN** 托管端点不可达
- **THEN** 本地 `facet chat` 仍能跑通一轮，不受影响

#### Scenario: 负例——本地依赖托管即违约

- **WHEN** 本地会话必须经托管端点才能完成
- **THEN** 判定违反开闭分界

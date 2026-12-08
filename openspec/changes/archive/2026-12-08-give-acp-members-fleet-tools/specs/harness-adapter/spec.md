# Spec Delta — harness-adapter

## ADDED Requirements

### Requirement: ACP adapter members get the same fleet tool rows as dsh

ACP 路径的子进程 SHALL 获得与 dsh 路径完全相同的舰队桥 MCP 行（`fleet`、`fleet-architect`），行内容来自同一个端点来源（`fleetBridgeEndpoint`），仅 wire 形状不同（dsh 为 loader row、ACP 为 http 行）。该对等 SHALL 在三条路（单人 dsh / pod dsh / ACP）的 MCP 行上以**同一组服务名与同一 header 集合**体现——同输入得同 URL 与 header 集合是该对等的结构判据。

#### Scenario: ACP 子进程的工具面含 fleet 与 fleet-architect

- **WHEN** 以一个非 public-facing 的部署描述符经 ACP 路径 spawn（无 origin 未就绪的情况）
- **THEN** 其 MCP 行含 `fleet` 与 `fleet-architect` 两行
- **AND** 两者的 URL 与 header 集合（`x-fleet-bridge-base`、`x-fleet-bridge-token`、`x-fleet-host-token`、`x-fleet-bridge-owner`）与 dsh 路径同一来源

#### Scenario: public-facing 部署不挂舰队桥

- **WHEN** 部署描述符标记 `public_facing === true`
- **THEN** ACP 路径的 MCP 行不含 `fleet` 与 `fleet-architect`
- **AND** 该门控与 dsh 路径使用同一判据（`descriptor.public_facing !== true`）

#### Scenario: owner 解析复用同一函数

- **WHEN** spawn 一个 ACP 成员
- **THEN** 桥行使用的 owner 与 input-request 挂载的 owner 来自同一个解析（`inputRequestOwnerOf(descriptor, config)`）
- **AND** owner 为空（部署者邮箱未知）时不追加需要 owner 的桥行，与 input-request 的既有处理一致

#### Scenario: origin 未就绪时不挂行

- **WHEN** `fleetBridge.origin` 缺失（桥尚未证明自己在 boot 时存活）
- **THEN** ACP 路径的桥行返回空数组，MUST NOT 挂载指向不可达地址的行
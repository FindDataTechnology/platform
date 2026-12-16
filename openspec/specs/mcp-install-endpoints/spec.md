# mcp-install-endpoints Specification

## Purpose
TBD - created by archiving change add-mcp-dual-form-endpoints. Update Purpose after archive.

## Requirements

### Requirement: MCP 目录条目可同时声明本地与云端两种连接形态

目录条目的 `configTemplate` SHALL 允许声明 `form`（缺省形态，`cloud` 或
`local`）与 `localConfigTemplate`（本地形态：stdio 命令或本机 URL）。
未声明的条目 MUST 保持原有单一形态语义不变。

#### Scenario: 双形态条目两形态齐备
- **WHEN** 某条目声明 `form: cloud` 且带 `localConfigTemplate`
- **THEN** 目录投影同时给出云端 url 与本地 command，二者原样带过

#### Scenario: 单形态条目零变化
- **WHEN** 某条目未声明形态字段
- **THEN** 投影结果与该能力引入前逐字节一致

### Requirement: 云端形态可指向任意自有部署（含第三方与私有化）

条目 SHALL 可声明 `endpointOverridable: true`；未声明 MUST 视为不允许，用户
端点恒为登记值。声明的条目安装后 MUST 允许用户把连接地址改为任意通过地址安全
判据的 URL，且该覆盖 MUST 在运行时连接中生效，而非仅存储。

#### Scenario: 覆盖到达真实连接
- **WHEN** 已安装条目的属主保存了自有部署 URL
- **THEN** 下一次 MCP patch 合成使用该 URL 连接，而不是登记地址

#### Scenario: 未声明不可覆盖
- **WHEN** 条目未声明 `endpointOverridable`
- **THEN** 端点写接口拒绝，界面不提供输入

### Requirement: 两条安装路径共用一份安装配置实现

pack 安装与市场安装路由 MUST 使用同一函数决定已装行配置（选形、剥占位头、
携带 `endpointOverridable`），MUST NOT 各自实现。

#### Scenario: 两路径产出同形
- **WHEN** 同一条目分别经 pack 引用与市场安装路由安装
- **THEN** 已装行的连接字段与覆盖声明一致

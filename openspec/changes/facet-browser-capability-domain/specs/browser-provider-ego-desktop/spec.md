# Spec Delta

## Purpose

ego lite 桌面节点 provider：把 mac/win 桌面上的真浏览器（有真人登录态、可交真人过验证）接入谦面浏览器能力域，作为"需要真人登录态取证"的补充 provider（Linux 集群无法运行 ego，故它只来自真实桌面节点）。

## ADDED Requirements

### Requirement: 桌面节点接入

ego provider SHALL 通过已注册的桌面节点接入：节点上运行 ego lite 并暴露命名实例，broker 经该节点驱动浏览器；未注册/离线节点 SHALL 返回不可用，MUST NOT 冒充在线。

#### Scenario: 在线节点可用
- **WHEN** 一个已注册且在线的 ego 桌面节点存在
- **THEN** broker 能经它创建浏览器会话并执行操作

#### Scenario: 离线节点如实报错
- **WHEN** 调用方请求一个离线的桌面节点
- **THEN** 返回不可用及原因，不落到其它 provider 冒充

### Requirement: 真人介入交接

当操作遇到必须由真人完成的步骤（无凭据的登录、验证码、二次验证），ego provider SHALL 把控制权交还真人并明确说明要做什么；真人完成后 SHALL 能续接同一会话上下文继续，MUST NOT 猜测凭据或静默绕过。

#### Scenario: 验证码交真人
- **WHEN** 流程中遇到验证码
- **THEN** provider 暂停并告知需人工完成，保留会话；人工完成后续接成功

### Requirement: 桌面登录态按用户隔离

ego provider SHALL 以 owner 为键隔离桌面浏览器的 profile/登录态；一个用户的桌面登录态 MUST NOT 被另一用户或其会话读取；节点被多用户共享时 MUST 按 owner 分 profile。

#### Scenario: 共享节点分 profile
- **WHEN** 两个 owner 经同一桌面节点使用浏览器
- **THEN** 各自只见自己的 profile 与登录态

### Requirement: 作为桌面补充档的定位

ego provider SHALL 仅在调用方显式选择桌面 provider、或策略判定"需真人登录态而自托管无头 provider 不满足"时使用；MUST NOT 作为 Linux 集群内的默认 provider（它在集群内不可运行）。

#### Scenario: 默认不选桌面档
- **WHEN** 调用方未指定 provider 且无"需真人登录态"要求
- **THEN** 系统使用自托管 provider，不默认走桌面节点

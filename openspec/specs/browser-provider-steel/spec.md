# browser-provider-steel Specification

## Purpose
Steel 自托管 provider：把 Steel（开源浏览器 API）作为 FACET 浏览器能力域在 Linux 集群上的默认 provider，提供 session/context 复用、CDP 句柄、以及到 broker 两形态（A/B）的适配与健康/配额契约。

## Requirements

### Requirement: 集群内自托管部署

Steel provider SHALL 作为独立服务部署在集群内（容器化，独立于业务 pod），并通过集群内可达的地址被 broker 调用。它 MUST NOT 暴露无鉴权的控制端口到不可信网络；对外暴露的入口 MUST 经鉴权。

#### Scenario: 集群内可达
- **WHEN** broker 在集群内以服务地址调用 Steel provider
- **THEN** 能创建会话、执行页面操作、取回截图，无需访问公网厂商

#### Scenario: 控制端口不裸暴露
- **WHEN** 从不可信网络尝试直接访问 Steel 的无鉴权控制端口
- **THEN** 该访问被拒（不经授权入口不可达）

### Requirement: 以 owner 维度复用会话上下文

Steel provider SHALL 以 owner 为键维护可复用的 browser context（cookie/localStorage 等登录态跨会话保持），使同一 owner 的后续会话复用已建立的登录态；不同 owner 的 context MUST 相互隔离。

#### Scenario: context 复用
- **WHEN** owner A 在 context 中登录后，broker 用同一 context 发起新会话
- **THEN** 新会话保留 A 的登录态

#### Scenario: context 隔离
- **WHEN** owner B 使用自己的 context 访问同站
- **THEN** 看不到 A 的登录态

### Requirement: 适配两种调用形态

Steel provider SHALL 把其会话能力同时适配到 broker 的 A（判据：broker 下发步骤脚本，provider 执行并回 pass/fail/unknown + 截图）与 B（租借：向调用方交出可连接的 CDP 句柄）两种形态，两种形态落在同一会话上下文。

#### Scenario: A 形态经 Steel 执行
- **WHEN** broker 以 A 形态下发一段步骤脚本
- **THEN** Steel provider 在目标会话中执行并返回结构化判据与截图

#### Scenario: B 形态交出 CDP
- **WHEN** broker 以 B 形态请求句柄
- **THEN** Steel provider 返回可被标准 CDP 客户端连接的端点

### Requirement: 健康与容量如实暴露

Steel provider SHALL 暴露健康与容量信息（存活、当前会话数、上限）；当达到容量上限时 SHALL 排队或明确拒绝，MUST NOT 静默丢弃或让调用方无限等待。

#### Scenario: 容量上限明确处理
- **WHEN** 并发请求超过 provider 配置的上限
- **THEN** 超出的请求被明确排队或拒绝（带原因），不是无响应

### Requirement: 真人接管经可交互实时视图

Steel provider SHALL 提供可交互的实时视图（可开关交互：鼠标点击/移动/滚轮、键盘、URL 栏、切标签都回传到同一会话），使流程遇到需真人完成的步骤（无凭据登录、验证码、二次验证）时，owner 能接管操作并在同一会话上下文续跑。实时视图入口 MUST 经 owner 鉴权，MUST NOT 以无鉴权的公共 URL 暴露在外。

#### Scenario: 人在实时视图里过验证码后脚本续跑
- **WHEN** A 脚本流程遇到验证码，broker 把该会话的可交互视图交给 owner
- **THEN** owner 在视图中手动完成验证码，脚本在同一会话上下文中继续，登录态随之落进该 owner 的 context

#### Scenario: 视图入口不裸暴露
- **WHEN** 非该 owner 的请求试图打开会话的实时视图
- **THEN** 被拒（经 owner 鉴权），不泄露会话画面或允许操作

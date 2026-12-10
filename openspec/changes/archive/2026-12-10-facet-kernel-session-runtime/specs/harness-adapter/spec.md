# Spec Delta

## ADDED Requirements

### Requirement: 内置 harness 经内核运行层被直接注册并驱动

内核的会话运行层 SHALL 能直接注册一个内置 harness adapter（经既有 `assertAdapter` 校验）并驱动一轮 turn，SHALL NOT 要求该 adapter 经由某个宿主产品的私有 manager 才能运转。host 对 adapter 的接线 SHALL 限于提供 spawnSpec / clientFactory 等构造参数。

#### Scenario: adapter 不经宿主 manager 也能跑

- **WHEN** 不做任何宿主 manager 接线，只用运行层注册内置 adapter 并 turn
- **THEN** 会话跑通一轮，返回文本与 usage，无宿主私有 manager 参与

#### Scenario: 负例——只有宿主 manager 能驱动即违约

- **WHEN** 内置 adapter 只能在某宿主产品的 manager 内部被驱动，离开它无法起会话
- **THEN** 判定未满足「内置 harness 可被内核运行层直接注册并驱动」

### Requirement: 用户 provider 优先注入 harness

当调用方提供用户自带的 provider（baseUrl + apiKey + model）时，运行层 SHALL 把它注入所选 harness 的 spawn 环境，MUST NOT 改用平台托管凭证；凭证解析 SHALL 走经济路由的固定链序（请求显式 → 用户 provider → 平台便捷登录 → 无）。

#### Scenario: provider 注入而非替换

- **WHEN** 以自定义 baseUrl + apiKey 起一个 ACP 会话
- **THEN** harness 进程的环境携带该 baseUrl 与 key，模型调用指向它

#### Scenario: 负例——平台凭证覆盖用户 provider 即违约

- **WHEN** 调用了提供用户 provider 的会话，但实际使用了平台托管凭证
- **THEN** 判定违约

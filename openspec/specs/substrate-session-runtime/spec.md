# substrate-session-runtime Specification

## Purpose
内核 harness 路由之上的会话运行层：宿主无关地注册执行引擎、起/停一个会话、驱动一轮 turn，并解析模型凭证（用户自带的 baseUrl + apiKey 为第一公民）。它让「内核能跑一个回合」成为可调用的事实，而不只是契约。

## Requirements

### Requirement: 会话运行层宿主无关

会话运行层 SHALL 以宿主无关的方式对外提供 `createSession`，接受 `{ harness, spawnSpec, provider }`，返回可 `turn` / `stop` / `info` 的会话句柄；SHALL NOT 要求任何特定宿主（壹座/萬星/某产品）存在或先运行。

#### Scenario: 只装内核也能起一个会话

- **WHEN** 在没有任何宿主产品的环境里用内置 harness 调 `createSession` 并 `turn`
- **THEN** 会话启动、一轮 turn 返回文本，无宿主私有依赖

#### Scenario: 负例——要求宿主私有概念即违约

- **WHEN** 会话运行层的接口要求调用方提供某宿主的私有进程/会话模型
- **THEN** 判定违约，须下沉到该宿主适配层

### Requirement: 内置 harness 可被直接注册并驱动

运行层 SHALL 内置至少一个可零外部配置注册的 harness（ACP 优先，dsh 紧随），把 adapter 经既有 `assertAdapter` 校验后注册进 registry；SHALL 以 `turn` 驱动一轮并收敛于该 adapter 的 `stopReason`，SHALL NOT 把 adapter 的传输层细节泄漏进运行层。

#### Scenario: ACP adapter 一轮 turn

- **WHEN** 以 `harness: "acp"` 提供 ACP 可执行文件的 spawnSpec 并 turn
- **THEN** 会话跑通一轮，返回文本，会话结束后 adapter 内无残留 session

#### Scenario: 能力缺失开放降级

- **WHEN** 所选 adapter 未声明某能力（如 streaming）
- **THEN** 运行层按能力缺失处理（未知而非硬失败），turn 仍可完成

### Requirement: 凭证解析以用户 provider 为第一公民

起会话前 SHALL 经经济路由解析模型凭证，链序为：请求显式 → 用户自带 provider（baseUrl + apiKey + model）→ 平台便捷登录 → 无。当用户提供了自带 provider 时，SHALL 以 env 注入所选 harness 并 MUST NOT 改走平台托管凭证；当无任何凭证时 SHALL 明确报「未配置 provider」，SHALL NOT 静默回退到平台账。

#### Scenario: 自带 key + base url 完全离线跑通

- **WHEN** 只提供用户自带的 baseUrl + apiKey + model，且机器不连任何平台服务
- **THEN** 一轮 turn 成立，模型调用走该 base url，不触达词元/平台

#### Scenario: 无凭证明确报错

- **WHEN** 未提供任何 provider 且用户未登录平台
- **THEN** 起会话失败并报「未配置 provider」，给出「填自己的」与「登录平台」两条路径，不偷偷用平台账

#### Scenario: 负例——绕过用户 provider 即违约

- **WHEN** 用户已提供自带 provider，而运行层仍使用平台托管凭证
- **THEN** 判定违约

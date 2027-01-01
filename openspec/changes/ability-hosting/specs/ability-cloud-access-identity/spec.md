# ability-cloud-access-identity (delta)

## ADDED Requirements

### Requirement: 云端能力访问以设备身份为前提

宿主（本地 cell / 壹座 / CLI）SHALL 以设备身份访问云端能力：设备持有 Ed25519 密钥对，私钥只留本机安全存储；凭绑定码把公钥绑定到账户，此后以 nonce 挑战签名静默换发平台 JWT。系统 MUST NOT 以共享密钥或长期明文口令作为宿主身份。

#### Scenario: 未配对设备不可用重件能力
- **WHEN** 一台未配对设备请求 `heavy` 能力
- **THEN** 返回 401 且不触达运行面，也不建立任何能力端点连接

#### Scenario: 配对被撤销后立即失效
- **WHEN** 账户在控制面撤销某设备
- **THEN** 该设备的后续请求在下一次校验即被拒（403），不依赖过期时间

### Requirement: 授权粒度是五元组，不是"登录即可用"

能力授权 SHALL 表达为 `(主体: 用户/租户/设备) × ability@version × 工具子集 × 额度 × 有效期`。授权写路径 SHALL 走统一 RBAC（deny 优先、未知动作 fail-closed）。仅持有身份凭证而未被授予某工具 MUST 被拒，且错误具名（`ability_tool_not_granted`）。

#### Scenario: 有身份无工具授权
- **WHEN** 某设备已登录且被授予 `data` 能力的查询工具，但请求未在授权子集内的工具
- **THEN** 返回 `ability_tool_not_granted`，不发起上游调用

#### Scenario: 未知动作 fail-closed
- **WHEN** 调用一个 RBAC 策略清单里不存在的动作
- **THEN** 判定为 deny，不因未匹配而放行

### Requirement: 调用令牌是短期、按能力与工具收窄的引用

每次会话或调用 SHALL 由平台铸造短期令牌，绑定 `tenant + abilityId@version(digest) + 工具白名单 + 配额 + TTL`。宿主侧 MUST 只持有令牌与凭据引用，MUST NOT 持有长期密钥明文；令牌与凭据 MUST NOT 出现在日志、审计摘要或任何导出物中。

#### Scenario: 令牌收窄到工具
- **WHEN** 为某会话铸造令牌，其授权工具为 `query` 与 `schema`
- **THEN** 使用该令牌调用其它工具被拒，且拒绝发生在平台侧而非仅客户端限制

#### Scenario: 摘要不泄密
- **WHEN** 导出端点注册表与令牌的审计摘要
- **THEN** 摘要不含任何 token / header 字面量，只含 `ok` / `source` / names / invalid / 过期时间

### Requirement: 额度从第一天存在，收费可以后置

系统 SHALL 提供软配额：按主体与能力维度限制速率与并发，超限 SHALL 告警并限速，MUST NOT 扣费或封禁账户。配额 MUST 与计费分离，使后续接入价目时不改门。

#### Scenario: 超软配额只限速
- **WHEN** 某设备超过声明速率
- **THEN** 返回限速错误并记录事件，账户与能力授权保持不变

### Requirement: 公共只读能力可匿名但必须显式声明

`auth: none` SHALL 只能是显式声明，并 MUST 同时声明限流；未声明的能力默认要求身份。`heavy`（`device` / `data` / `batch`）MUST NOT 支持匿名。

#### Scenario: 未声明即要求身份
- **WHEN** 某 `light` 能力未声明 `auth`
- **THEN** 匿名调用被拒，要求登录

#### Scenario: 重件不可匿名
- **WHEN** 某 `data` 能力被配置为匿名可访问
- **THEN** 校验拒绝该配置并点名 `heavy_requires_identity`

# ciyuan-account

## ADDED Requirements

### Requirement: 粘贴 key 绑定（平台不接触密码）

客户 SHALL 能通过粘贴一把自建的词元 key 完成绑定，全程不把密码交给平台。

客户在词元控制台自行登录（用词元的 OIDC 或密码，那是词元自己的事）并创建 key，
回到平台粘贴。平台 MUST NOT 在该路径上接收、转存、记录任何密码或 OIDC 会话。

粘贴的 key SHALL 与平台代铸的 key 同等对待：同一套存储、同样可断开、同样进入凭证库。
绑定来源 SHALL 如实记录（`pasted-key` / `account` / `password`），因为三种来源对客户的
承诺不同（见「来源必须可辨」）。

形状不合（非 `sk-` 前缀、过短）的输入 SHALL 被拒绝，且响应体与日志 MUST NOT 回显原值。

#### Scenario: 粘贴后绑定生效且平台侧无密码

- **WHEN** 客户粘贴一把有效的词元 key
- **THEN** 该 key 进入凭证存储，`/api/ciyuan-account/connection` 报 `source: "pasted-key"`
- **THEN** 平台日志、数据库、凭证文件与 trace 中 MUST NOT 出现任何密码

#### Scenario: 非法形状被拒且不回显

- **WHEN** 客户粘贴一个非 `sk-` 前缀或过短的值
- **THEN** 请求被拒绝并说明形状要求
- **THEN** 响应体与日志 MUST NOT 包含该原值

### Requirement: 绑定来源必须可辨

卡面 SHALL 按绑定来源区分表述，MUST NOT 合并为一句笼统的「已绑定」——不同来源是
对客户的不同承诺。

| 来源 | 承诺 |
|---|---|
| 粘贴 key | 我们从未见过你的密码 |
| 平台代铸（密码） | 密码已在绑定后立即丢弃，未落库、未记日志 |
| OIDC 授权（若将来词元开放） | 我们在你的浏览器里完成授权，未接触密码 |

#### Scenario: 三种来源三种文案

- **WHEN** 卡面显示已绑定
- **THEN** 文案随来源不同而不同
- **THEN** MUST NOT 用「已绑定」一句盖过来源差异

### Requirement: 一键 OIDC 授权是外部依赖，不是本仓能实现的

「客户点一下授权、平台自动铸 key」需要词元侧开放第三方可兑换的授权流，或允许
`redirect_uri` 指向平台。**当前词元实现两者都不支持**（实测：`GET
/api/v1/auth/oauth/oidc/start` 的 302 中 `redirect_uri` 写死为词元自己的 callback，
`state` 由词元生成）。

平台 MUST NOT 假装支持一键授权。若将来词元侧开放，本能力可在此基础上扩展；
在那之前，绑定走「粘贴 key」与「密码」两条真实可用的路径。

#### Scenario: 不实现假的一键授权

- **WHEN** 产品面呈现绑定入口
- **THEN** 它提供的路径 MUST 是当前真的能走通的（粘贴 key / 密码）
- **THEN** MUST NOT 展示一个点了会静默失败的「一键授权」按钮

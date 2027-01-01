# ability-distribution (delta)

## ADDED Requirements

### Requirement: 能力制品以单文件容器分发且可确定性重建

系统 SHALL 提供 `ability-bundle/1` 单文件容器，内含：`bundle.json`（`formatVersion`、`abilityId`、`version`、`origin`、内容清单 `files[]`（相对路径 + sha256））、`ability.json`（该版本 manifest 的逐字节快照）、`kit/`（skills 正文、toolkit、components、dashboards 资产）、`dependencies`（`mcpServers` 注册名与端点声明、`skillRefs`、`bench` 资产引用）。容器 MUST NOT 包含明文凭据或客户数据。

导出对同一输入重复执行 SHALL 产出摘要一致的容器（条目序与时间戳归一）。

#### Scenario: 重复导出确定性
- **WHEN** 对同一已发布版本连续导出两次
- **THEN** 两份 `files[]` 摘要清单逐项相同

#### Scenario: 凭据不进制品
- **WHEN** 某 ability 的 `mcpServers` 声明了凭据引用
- **THEN** bundle 只携带引用名，MUST NOT 携带凭据值

### Requirement: 导入复用既有安装校验管线

导入 SHALL 以 `{abilityId, version, manifest}` 等价形状调用既有安装校验链，MUST NOT 新建第二条校验链。解包 SHALL 在受控临时区完成，拒绝路径穿越条目与超限体积；任一 `files[]` 摘要不符 SHALL 以结构化错误整体拒绝且不落半包。

#### Scenario: 篡改整体拒绝
- **WHEN** 导入一个被改动任意 skill 字节的 bundle
- **THEN** 返回结构化校验错误（含失配路径），安装态与技能体均无写入

#### Scenario: 离线不免检
- **WHEN** bundle 的 manifest 触发既有安装规则（技能冲突、MCP 引用不可解析）
- **THEN** 报错与同内容联网安装逐字段一致

### Requirement: 公有能力有平台签名与验签

平台发布到 `public` 可见性的版本 SHALL 携带平台签名；强制模式下未签名或验签失败的 bundle MUST 被拒绝，且错误具名「签名不可信」而非「版本不存在」。

#### Scenario: 未签名被拒
- **WHEN** 强制模式下导入一个无签名的 public ability bundle
- **THEN** 返回签名不可信错误，无物化

#### Scenario: 私有 bundle 不受此限
- **WHEN** 租户导出并回导自己 `private` 能力的 bundle
- **THEN** 不要求平台签名，摘要校验照旧

### Requirement: 通道升级在本地可观测且不静默

本地宿主在 `refreshMount` 时 SHALL 按通道指针重新解析；无活跃匹配且失败全部因 `deprecated` 时 SHALL 保留旧快照并返回 `retained: true` 与警告；`archived` / `retired` MUST 拒绝刷新并返回结构化错误。

#### Scenario: stable 前移后升级
- **WHEN** 云上 `stable` 前移到新 minor，本地挂载在下一回合刷新
- **THEN** 挂载 digest 更新，事件记录升级来源与时间

#### Scenario: 归档版本不静默续用
- **WHEN** 挂载锁定版本被标为 `archived`
- **THEN** 刷新返回结构化错误并点名版本与状态

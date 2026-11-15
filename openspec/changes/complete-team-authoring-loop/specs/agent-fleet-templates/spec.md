## ADDED Requirements

### Requirement: 导出与晋升动作在舰队面可达

`agent-fleet-templates` 的「现役舰队可导出为模板」与 `agent-promotion-channel` 的「实例状态可晋升为 Studio 草稿」两条既有要求 SHALL 在舰队运行面（驾驶舱 / 团队详情）有可达的动作入口。服务端端点存在而无任何界面入口，SHALL 视为该要求未被满足——能力的存在性由用户可达性判定，不由端点存在性判定。

- 导出动作 SHALL 交付可被既有 `from-template` 通道再次实例化的模板清单。
- 晋升动作 SHALL 遵循既有单向闸门与 v1 fork 范围契约；确认界面 SHALL 如实列出 fork 范围与「未包含」项。
- 晋升通道未配置（供给域不可达 / 内部令牌缺失）时，动作 SHALL 如实呈现其不可用原因与其错误码语义，MUST NOT 静默失败、MUST NOT 呈现为成功。

#### Scenario: 导出动作在舰队面可达并可用

- **WHEN** 主人打开一支现役团队的详情面
- **THEN** 存在导出入口；触发后得到模板清单文件，且该清单可被 `from-template` 实例化为一支新团队

#### Scenario: 晋升动作在舰队面可达

- **WHEN** 主人对一支在跑团队执行晋升
- **THEN** 供给域 Studio 出现该团队配置态的草稿，provenance 记录来源团队与时刻，确认界面列出 fork 范围与「未包含：记忆/会话历史」

#### Scenario: 通道未配置如实拒绝

- **WHEN** 供给域晋升通道未配置时主人执行晋升
- **THEN** 界面呈现如实原因（通道未配置），不产生草稿，也不呈现为成功

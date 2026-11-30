# Spec Delta

## ADDED Requirements

### Requirement: 详情读面呈现目标与能力域

详情读面 SHALL 把 `promise` 作为首屏的一句话目标原样呈现，SHALL 把 `domain`（缺省回落到条目归位线）作为能力域 chips 呈现，标签 SHALL 来自声明词表，SHALL NOT 显示原始 slug。

降级链：`promise` 缺失时 SHALL 呈现 `description` 的首句（整词边界截断）；`domain` 与线都缺失时 SHALL 省略能力域槽位，SHALL NOT 渲染空行或占位文案。

#### Scenario: 声明了承诺与领域的条目
- **WHEN** 一个条目的最新版本声明 `promise` 与 `domain`
- **THEN** 详情首屏呈现该承诺原文与每个领域词表标签，承诺文本逐字一致

#### Scenario: 领域缺省回落到线
- **WHEN** 一个条目没有声明 `domain` 但归位到某条供给线
- **THEN** 能力域 chips 呈现该线的词表标签

#### Scenario: 两者都缺失时省略能力域
- **WHEN** 一个条目既没有 `domain` 也没有可解析的归位线
- **THEN** 详情不出现能力域槽位，版式不因此产生空行

### Requirement: 显示字段完整性在发布面给出可对账告警

发布面 SHALL 在最新版本声明的显示字段（`identity` / `promise` / `audience` / `outcomes` / `examples` / `domain`）不完整时给出结构化告警，逐项列出缺失字段；告警 SHALL NOT 拦截发布，SHALL NOT 代替作者生成或预填任何内容。

告警的缺口集合 SHALL 与运营面的显示字段缺口对账（`显示字段的缺口必须可对账`）使用同一判定：字段缺席才算缺口，降级渲染不算覆盖。

#### Scenario: 缺字段的发布仍成功并留下缺口
- **WHEN** 作者发布一个只带 `description` 的新版本
- **THEN** 发布成功，响应携带按字段列出的缺口清单
- **AND** 运营面的缺口对账随后报到同一组缺失字段

#### Scenario: 不代替作者填写
- **WHEN** 发布面检测到 `promise` 缺失
- **THEN** 它不生成、不预填、不映射任何承诺文本，只报告缺口

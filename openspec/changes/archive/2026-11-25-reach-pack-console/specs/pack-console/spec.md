## ADDED Requirements

### Requirement: 详情页把声明的看板接上可打开的入口

pack 详情页 SHALL 让声明的看板与可打开的看板入口对上，四种状态各自如实、不得合并：无声明不渲染；有声明未建队呈现「需先建队」；已建未发布不提供分享链接；已发布提供只读 `share` 入口。入口 SHALL 只在安装宿主（壹座）出现。链接目标 SHALL 是既有只读 `share` 面，详情页 SHALL NOT 自行渲染看板块。

#### Scenario: 已发布给分享链接
- **WHEN** 某 pack 声明了 `console`，其模板集群已建且已发布（有 slug）
- **THEN** 详情页出现「查看对外看板」链接，指向谦面公开页 `/t/<slug>`
- **AND THEN** 该链接的目标是只读 `share` 面

#### Scenario: 未发布不给死链
- **WHEN** 该 pack 的集群已建但未发布
- **THEN** 详情页呈现「看板未发布」并说明可发布，不出现分享链接

#### Scenario: 未建队如实说明
- **WHEN** 某 pack 声明了 `console` 但尚无其实化的集群
- **THEN** 详情页呈现「需先建队」，不出现看板链接

#### Scenario: 无声明不渲染
- **WHEN** 某 pack 没有 `console` 声明
- **THEN** 详情页不渲染看板区，隐藏态与本次变更前逐字节一致

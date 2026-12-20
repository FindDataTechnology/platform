# line-reception-copilot Specification

## Purpose
TBD - created by archiving change unify-outward-conversation-windows. Update Purpose after archive.

## Requirements

### Requirement: 线路站点以发布包挂载接待副驾

各产品线官网 SHALL 通过发布版接待副驾组件（或等价一行 loader）挂载，MUST NOT 保留仓内 `SiteCopilot` 副本。挂载只声明线 id、页面上下文与允许的站内动作。

#### Scenario: 删除副本后行为不变
- **WHEN** 某线把自带 `SiteCopilot.tsx` 换成发布包挂载
- **THEN** 上下文、导航动作与未绑定降级与替换前一致

#### Scenario: 多线同一实现
- **WHEN** 多条线同时接入
- **THEN** 引用同一份发布版实现，MUST NOT 各自复制源码

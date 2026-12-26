## ADDED Requirements

### Requirement: 叙事看板头部接入长期协作指标下钻与新鲜度提示

`/work-narratives` 看板头部 MUST 展示当前生效 profile 的新鲜度 SLO（默认 300 秒，中文提示“新鲜度 SLO 5 分钟”）与待拍板队列数量（页面初始化及刷新时从 attention counts 读取真实 pending 数，未取得时显示 `—`），并提供指向 `/observability.html#collab-metrics` 的「长期协作指标 →」入口，供用户从工作叙事视图下钻到指标快照/世代与 profile 对比面板。

#### Scenario: 叙事看板头部可见久期与指标入口
- **WHEN** 打开 `/work-narratives` 看板并完成初始化加载
- **THEN** 头部显示 profile 新鲜度 SLO 与待拍板数量（真实计数），点击「长期协作指标 →」跳转到 observability 指标面板锚点 `#collab-metrics`
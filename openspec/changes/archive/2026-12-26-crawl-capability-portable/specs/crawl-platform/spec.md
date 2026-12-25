# crawl-platform spec delta — crawl-capability-portable

## Purpose

让抓取能力（manifest 声明 + 适配器 + 胖 runner + 调度）可搬运到客户本地单机运行，
业务语义与集群形态保持一致，用户可在本地构建自己的信息流。

## ADDED Requirements

### Requirement: 抓取能力 MUST 可搬运到客户本地单机运行

抓取面（manifest 声明 + 适配器 + 胖 runner + 调度）MUST 能在客户本地一台装了
docker 的机器上运行，不依赖 k3s / ArgoCD / NodePort；调度宿主由集群 CronJob 换为
本地 timer，业务语义（源标识、参数、水位字段、落库 schema）MUST 与集群形态一致。

#### Scenario: 空机器三步起量
- **GIVEN** 一台只有 docker 的空机器
- **WHEN** 按 runbook 三步安装并启动交付包
- **THEN** 至少一个真实源的抓取完成且目标库 `rows > 0`

#### Scenario: 加源不触碰 runner 本体
- **GIVEN** 本地形态已运行
- **WHEN** 新增一个源（只写 `spiders/<src>/manifest.yaml` + 适配器）
- **THEN** 下一次调度即出现该源，runner 本体文件零改动

### Requirement: 同一份 manifest MUST 在集群与本地两形态渲染一致

同一 `spiders/<src>/manifest.yaml` 在集群形态（chart → CronJob）与本地形态
（本地 timer）渲染出的源标识、参数、水位字段 MUST 逐字段一致；渲染漂移 MUST 被判红
并点名差异字段。

#### Scenario: render parity 探针
- **GIVEN** 三个真实源的 manifest
- **WHEN** 跑 render parity 探针（两种渲染器各出参数集）
- **THEN** 三个源的全部参数字段一致；任一字段漂移探针非零退出并点名该源与字段

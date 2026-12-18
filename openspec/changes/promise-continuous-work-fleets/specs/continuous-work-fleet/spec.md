# Spec Delta

## Purpose

跨领域持续工作舰队把宣传里的「多支 AI 团队同时替你工作」落成可实例化、可值守、可机检的产物与拍板链；它覆盖九大领域的真实运行面，而不是模板 Existence。

## ADDED Requirements

### Requirement: 九大领域持续工作覆盖

系统 MUST 为软件研发、ERP、电商、投研、视频、法律、行业监测、教育、承诺市场各登记至少一支持续工作舰队，且每支 MUST 有：角色化成员、节奏（cron + 时区）、KPI 槽位、产物读面、decisions 待拍板入口、可机检探针。模板仅存在而未被实例化，不算覆盖。

#### Scenario: 每域都有可查的持续工作舰队
- **WHEN** 读取跨领域覆盖矩阵
- **THEN** 九个领域每个至少有一行，含 packId / fleetId / 成员角色 / cron / KPI 槽位 / 探针路径 / 最近一次真实判据结果；缺任一项该域判红并点名缺项。

#### Scenario: 模板未点火不算持续工作
- **GIVEN** 某域只有已发布 fleet pack，无实例或无最近一轮值守记录
- **WHEN** 探针判该域
- **THEN** 返回 EXIT=1 并点名「未实例化 / 未点火」，不得因为模板存在而判绿。

### Requirement: 真实例化与点火判据

每支入选舰队 MUST 经 `POST /api/fleets/from-template` 真实例化，并至少完成一轮可观察值守（手动点火或定时触发），产物 MUST 带 source_ref 三元组且停在 draft 等拍板；decisions MUST 有本舰队来源的待拍板项。基础设施不可达 MUST 返回 EXIT=2，不得退化为通过。

#### Scenario: 一轮值守后四类判据全达
- **WHEN** 对已点火舰队跑探针
- **THEN** ①成员窗口内有 report_status 且 KPI 非零；②日报/异常/初稿三类产物在 wire-build 读面可查、source_ref 完整、status_history 无 published；③主编/汇总页存在且关键数字与报数一致；④decisions 有 ≥1 条待拍板项，探针 EXIT=0。

#### Scenario: 基础设施不可达判不出
- **GIVEN** API 不可达或鉴权失败
- **WHEN** 跑探针
- **THEN** 打印真实 HTTP 状态并返回 EXIT=2，不得写 PASS。

#### Scenario: 暂停一岗必判红
- **GIVEN** 某支已点火舰队的一个产出岗被暂停
- **WHEN** 在同一窗口跑探针
- **THEN** EXIT=1 并点名该岗与缺失槽位。

### Requirement: 定时读者与登记

每支标为 `electrified` 的持续工作舰队 MUST 有定时读者（cronjob 或 CI workflow），且探针 MUST 登记在 `fd-infra-deploy/tools/chain-probes.json`；没有读者或读者从未成功者 MUST 保持 `probe_only`，不得标 `electrified`。

#### Scenario: probe_only 不被冒充已通电
- **GIVEN** 探针已登记但 reader=null
- **WHEN** chain-probes 闸检查
- **THEN** state=probe_only 被如实打印，不计 electrified，也不判红。

#### Scenario: 已通电必须有活读者
- **GIVEN** 某条登记 state=electrified
- **WHEN** chain-probes 闸检查
- **THEN** 读者存在且最近一轮成功；否则点名 reader-missing / reader-stale。

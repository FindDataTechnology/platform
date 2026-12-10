# Spec Delta

## ADDED Requirements

### Requirement: 工具创建的是 work 路由任务，不落第二份作业记录

调度工具（create / list / update / pause / delete / run-now）SHALL 以 work 路由任务地址为唯一标识；宿主 MAY 以该地址保存执行绑定（preset、专属会话、集群字段），MUST NOT 保存第二份任务记录或与闭集冲突的状态。工具 SHALL 只作用于本 cell 用户根下的任务。

#### Scenario: 工具创建后读面同一地址

- **WHEN** agent 通过 create 工具声明一条定时任务
- **THEN** 返回的任务地址与任务中心、WS 事件看到的是同一个
- **AND** 不存在第二条并行的作业记录

#### Scenario: 列表与任务中心同批地址

- **WHEN** agent 调用 list 工具
- **THEN** 返回的任务地址集合与任务中心读面一致（受同一用户根与 cell 作用域约束）

#### Scenario: 负例——宿主另存作业即违约

- **WHEN** 工具写入一条 job 记录，而 work 路由任务记录另有一份
- **THEN** 判定为第二份任务记录，须改为同一地址上的执行绑定

# Spec Delta

## MODIFIED Requirements

### Requirement: Cron and resources tabs cover the mini-program surfaces

The cron tab SHALL list scheduled tasks with their schedule, state, and enable/disable control matching mini-program behavior; the resources tab SHALL list the resource library with preview for charts (embedded renderer) and, for files, metadata plus row actions matching mini-program behavior — at least open/return-to-source-session, rename, and delete, using the shared resource endpoints (not a second data path). Both tabs SHALL reflect server state on refresh.

#### Scenario: cron list and toggle

- **WHEN** the user opens the cron tab and disables a task
- **THEN** the task's state updates to match the server's response

#### Scenario: resources browse and preview

- **WHEN** the user opens a chart resource
- **THEN** it renders via the embedded chart renderer

#### Scenario: 文件资源行有可用动作

- **WHEN** 用户在资源 tab 看到一条 file 资源
- **THEN** 该行提供可用动作（至少：回到来源会话、重命名、删除），不再是点击无反应

#### Scenario: 回到来源会话

- **WHEN** file 资源的来源会话仍存在且用户选择回到来源
- **THEN** 客户端切到该会话（`switch_session`）；来源会话已不在时该动作如实不可用，不误跳

#### Scenario: 删除后列表同步

- **WHEN** 用户删除一条资源且服务端确认成功
- **THEN** 列表移除该行并反映新的总数；失败时保留该行并如实报错，不假删

#### Scenario: 动作走共享端点

- **WHEN** 客户端执行重命名或删除
- **THEN** 它调用与小程序/web 相同的资源端点（`@platform/core` 导出），MUST NOT 建平行取数路径

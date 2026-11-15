## ADDED Requirements

### Requirement: 派发只发生在一个可能成功的岗位上

岗位之间的派发（`POST /api/fleets/:id/dispatch`）SHALL 在创建回合前解析目标岗位的可运行性；目标不是「活着」时 SHALL 拒绝并说明原因，SHALL NOT 创建一个注定失败的回合。

- 判定 SHALL 复用 `resolveFleetTarget`（与草稿写入面 `validateFleetDraft`、读面 `deriveMemberStatus` 同一口径）。派发面 SHALL NOT 自建第二套存活判据。
- 工具岗（`target_kind=tool`）与集群岗 SHALL NOT 被本判据拒绝：工具的能力面在运行期如实判定（`add-tool-posts` 的既有决定），集群岗在既有的「无手动车道」守卫处已被拒。
- 拒绝 SHALL 是客户端错误（409），错误文案 SHALL 点名岗位标题与它被停用的原因（目标不存在 / 待补岗），使调用方知道该补岗而不是重试。
- 本判据 SHALL 为纯函数并单独可测，两个方向都要钉住：死目标拒绝、活目标放行。

#### Scenario: 目标岗位已不存在时派发被拒

- **WHEN** 幕僚长向一个 `target_kind=persona`、`target_id` 不在 roster 里的岗位派活
- **THEN** 请求以 409 拒绝，文案点名该岗位标题与「目标不存在」
- **AND** 平台不创建任何回合（`member_turn_events` 不新增该岗位的行）

#### Scenario: 活着的岗位照常接受派发

- **WHEN** 目标岗位的 persona 在 roster 里（或目标类型为 tool）
- **THEN** 派发照常创建回合，返回 201 与 `taskId`

#### Scenario: 判据与草稿写入面同源

- **WHEN** 同一份目标同时经过 `validateFleetDraft`（写草稿）与派发构造
- **THEN** 两处对「这个目标是否活着」给出相同答案（同一 `resolveFleetTarget`）

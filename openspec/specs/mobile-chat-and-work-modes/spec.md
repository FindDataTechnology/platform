# mobile-chat-and-work-modes Specification

## Purpose
移动端的双模式执行拓扑：把"轻对话"和"重派活"落到两个明确的执行位置——聊天模式由手机直连 LLM 完成、不启动任何实例；工作模式把任务经 FACET（控制面）派给壹座执行。两者边界清晰，谁不冒充谁。

## Requirements

### Requirement: 聊天模式在手机上直接完成，不启动实例

聊天模式 SHALL 在手机上以单轮模型调用直接完成对话，MUST NOT 启动或连接任何壹座 cell、MUST NOT 需要设备配对。它 SHALL 使用用户自己的模型调用键（`sk-`）调用 OpenAI 兼容网关的 `POST /v1/chat/completions`，密钥只存设备安全存储（`expo-secure-store`），MUST NOT 落日志。

#### Scenario: 未配对也能问一句
- **WHEN** 一台从未配对的手机进入聊天模式并发起一问
- **THEN** 它在手机上直接得到模型回复，全程不启动任何 cell、不触发配对

#### Scenario: 小活即时返回
- **WHEN** 用户在聊天模式请求改写/翻译/摘要这类单轮任务
- **THEN** 结果由一次直连模型调用返回，不经过 WS、不经过任何壹座进程

#### Scenario: 密钥不入日志
- **WHEN** 聊天模式发起模型调用
- **THEN** `sk-` 键只出现在请求头、存于安全存储，MUST NOT 出现在任何日志、崩溃上报或 UI 回显

### Requirement: 聊天模式缺少可用键时如实降级

聊天模式在缺少有效 `sk-` 键或网络不可达时 SHALL 如实提示（引导配置键或说明离线不可用），MUST NOT 静默失败、MUST NOT 假装有回复。本版本不内置本地模型，离线时聊天模式能力就是不可用，SHALL 明说。

#### Scenario: 无键引导配置
- **WHEN** 手机没有可用的模型调用键而用户发起聊天
- **THEN** 界面引导用户配置键（或说明该模式需要一把键），不弹空白回复

#### Scenario: 离线明说不可用
- **WHEN** 设备离线且未内置本地模型
- **THEN** 聊天模式说明当前不可用（因为需要网络），而不是卡住或伪装成在思考

### Requirement: 工作模式经 FACET 派活，手机不直连执行体

工作模式 SHALL 把任务交给**FACET**作为控制面（它负责识别用户、可用 pack、目标团队），由 FACET 驱动壹座执行；手机 MUST NOT 直接向执行体（cell/fleet）发起执行写操作。完成与待批 SHALL 回到手机（推送或可轮询的收件面）。工作模式 SHALL 与聊天模式互不冒充：聊天模式的单轮对话 MUST NOT 被计为一次派活，工作模式的团队执行 MUST NOT 被降级成手机本地单轮。

#### Scenario: 派活走控制面
- **WHEN** 用户在工作模式派一支团队去完成一项多步任务
- **THEN** 请求经 FACET（带用户身份与目标 pack/团队）转给壹座执行，手机不直接调执行端点

#### Scenario: 完成与待批回到手机
- **WHEN** 一次工作模式的派活完成或需要用户拍板
- **THEN** 用户能在手机上收到该结果/待批（推送或收件面），无需坐在电脑前

#### Scenario: 两模式不互相冒充
- **WHEN** 用户在聊天模式问一句话
- **THEN** 它不创建任何团队/派活记录；反之工作模式的执行不被当作聊天单轮在本地完成

### Requirement: 工作模式派活只走 FACET dispatch 契约

手机工作模式的派活请求 SHALL 对准 FACET 的 `POST /api/facet/mobile/dispatch`（路径与形状作为下一条 `facet-mobile-dispatch` 的客户端输入）：`Authorization: Bearer <kind="app" 的配对 token>`，请求体 `{packId, params:{task,…}, version?}`，成功响应 `{fleetId, streamUrl}`；`not-deployed`/`pack_missing`/`unauthorized`/`unreachable` SHALL 原样呈现。执行实况与待批的来源 SHALL 是成功响应给出的 `streamUrl`（FACET 转发的 AG-UI SSE）与 `GET /api/facet/mobile/inbox`（owner-only 口径），拍板沿用既有 `answerDecision` 语义。客户端 MUST 在响应含非空 `fleetId` 前视为未派活。

#### Scenario: 成功以 fleetId 为准
- **WHEN** dispatch 返回 HTTP 200 但缺少非空 fleetId
- **THEN** 手机把它当作未派活（如实报坏响应），不渲染执行中

#### Scenario: 状态如实透传
- **WHEN** dispatch 返回 `not-deployed` 或 `pack_missing`
- **THEN** 手机原样呈现该状态，不改写成"已派活"

### Requirement: dispatch 未建立前工作入口不声称可用

在 `facet-mobile-dispatch` 建立前（dispatch 未就绪），工作模式入口 SHALL 只呈现前提与引导，MUST NOT 发起该请求、MUST NOT 显示"已派活"。聊天模式 MUST NOT 调用 `/api/facet/mobile/dispatch`，工作模式 MUST NOT 调用 `/v1/chat/completions`。

#### Scenario: 未就绪不假派活
- **WHEN** 团队控制面尚未连接时用户在工作模式提交派活
- **THEN** 界面如实说明"派活需先连接团队控制面"，不发出 dispatch 请求，也不出现"已派活"状态

#### Scenario: 两模式各走各的端点
- **WHEN** 客户端分别处于聊天模式与工作模式
- **THEN** 聊天模式只调 `/v1/chat/completions`，工作模式只调 `/api/facet/mobile/dispatch`，互不调用对方端点

### Requirement: 模式边界对用户可见且默认轻

App SHALL 提供明确的「聊天 / 工作」模式切换，聊天为默认进入态（无需实例即可用）。从一个模式发起的操作 MUST NOT 在另一个模式下被无声执行：界面 SHALL 让当前模式与操作对应的执行位置清楚可辨。

#### Scenario: 默认进聊天模式
- **WHEN** 用户打开 App 且尚未配任何实例
- **THEN** 默认进入聊天模式并可立即使用；工作模式入口可见但其前提（连接/身份）如实说明

#### Scenario: 模式与执行位置可见
- **WHEN** 用户准备发起一个操作
- **THEN** 界面让用户知道它将在手机上直接做（聊天）还是派给团队执行（工作）

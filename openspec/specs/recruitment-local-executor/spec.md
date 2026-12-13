# recruitment-local-executor Specification

## Purpose
让云端在不持有用户登录态的前提下，把一次经用户逐次确认的投递意图交给用户本机的执行器，由它调用 BOSS/领英本地工具完成投递，并把结果写回承诺市场。风险在确认页一次说清；不批量、不静默、不重试未知结果。

## Requirements

### Requirement: 设备必须经配对后才能领取投递意图

`fd-recruitment-bridge pair` SHALL 用云端签发的 8 位一次性配对码换取 32 字节设备 token；云端只存 `sha256(token + pepper)`，不存明文。执行器 MUST 只通过出站 HTTPS 长轮询访问云端，MUST NOT 开放任何入站端口，MUST NOT 上传 Cookie、session token、密码或简历文件。`revoke` MUST 立即让该设备的未领取意图取消、已领取意图停止。配对码 MUST 10 分钟过期且只能用一次。

#### Scenario: 配对成功

- **WHEN** 用户在云端生成配对码并在本机运行 `fd-recruitment-bridge pair`
- **THEN** 执行器拿到 `device_id` 与设备 token，`status` 显示在线，云端只出现 token 哈希

#### Scenario: 配对码过期

- **WHEN** 用户在 10 分钟后使用配对码
- **THEN** 返回 `pairing_code_expired`，不签发 token

#### Scenario: 设备被撤销

- **WHEN** 用户在云端撤销设备后执行器再次 claim
- **THEN** 返回 401 `device_revoked`，执行器停止轮询并提示重新配对

#### Scenario: 执行器不开入站端口

- **WHEN** 执行器启动后扫描本机监听端口
- **THEN** 不出现 `fd-recruitment-bridge` 的监听端口，云端也不能主动连接本机

### Requirement: 投递意图必须有明确状态机

`create_application_intent` SHALL 创建 `awaiting_confirmation` 意图；`confirm_application_intent` 后才进入 `queued`；执行器 claim 后为 `claimed`，开始执行为 `running`，终态为 `succeeded`/`failed`/`unknown`/`cancelled`。同一设备同时 MUST 只允许一个 `claimed`/`running` 意图；同一 `(user_id, source, job_id, resume_ref_hash)` MUST 只允许一个非终态意图。租约 60 秒、心跳 15 秒；租约过期且无结果才可重新入队；`unknown` MUST NOT 自动重新入队。重新入队的意图在执行前 MUST 先查平台已投递状态（BOSS `boss me --section deliver`，领英 `get_saved_jobs(stage="applied")`）；已投递 MUST 记 `already_applied`，MUST NOT 再次 apply。

#### Scenario: 创建后未确认

- **WHEN** 调用 `create_application_intent` 但没有调用 `confirm_application_intent`
- **THEN** 意图停在 `awaiting_confirmation`，执行器 claim 不到

#### Scenario: 重排前发现已投

- **WHEN** 租约过期后执行器重新领取，查平台发现该岗位已在投递记录
- **THEN** 记 `already_applied`，MUST NOT 再次执行 apply

#### Scenario: 重复创建同一岗位

- **WHEN** 同一用户对同一来源、同一岗位、同一简历再次创建意图
- **THEN** 返回已有 `intent_id`，不新建第二条

#### Scenario: 租约过期且无结果

- **WHEN** 执行器 claim 后 60 秒没有心跳也没有结果
- **THEN** 意图回到 `queued`，但仅在 `result` 为空时；执行器下次 claim 前必须先查平台

#### Scenario: 结果未知不重排

- **WHEN** 执行器回传 `outcome=unknown`
- **THEN** 意图进入 `unknown` 终态，MUST NOT 自动回到 `queued`

### Requirement: 每次投递必须逐次确认并披露风险

`confirm_application_intent` SHALL 是 **UI-only** 端点，MUST NOT 注册为 MCP 工具；模型 MUST NOT 代替用户确认。确认时 SHALL 签发 5 分钟一次性 `confirmation_token`，绑定 `intent_id`、`user_id`、`device_id`、`source`、`job_id`、`resume_ref_hash`、`answers_hash`、`payload_hash`。确认页 MUST 展示岗位、公司、来源、工具名与版本、简历别名、答案摘要和风险提示；用户 MUST 勾选「我已知悉账号风险，确认投递」后才能确认。token 重用、过期或 payload 变化 MUST 返回 `confirmation_invalid`，执行器 MUST NOT 执行。

#### Scenario: 模型尝试确认

- **WHEN** 模型调用任何 MCP 工具试图把意图置为 `queued`
- **THEN** 返回 `confirmation_requires_ui`，状态不变

#### Scenario: 没有确认 token

- **WHEN** 执行器收到一个只有 `intent_id` 没有 `confirmation_token` 的 claim
- **THEN** 拒绝执行并回传 `confirmation_invalid`

#### Scenario: 确认后 payload 变化

- **WHEN** 用户在确认后修改了答案或简历别名
- **THEN** `payload_hash` 不匹配，原 token 失效，必须重新确认

#### Scenario: 未勾选风险

- **WHEN** 用户没有勾选「我已知悉账号风险」
- **THEN** 确认按钮不可用，确认端点返回 `risk_acknowledgement_required`

#### Scenario: token 重用

- **WHEN** 同一个 `jti` 第二次用于执行
- **THEN** 返回 `confirmation_invalid`，第二次不执行

### Requirement: BOSS 写操作只允许 single apply

BOSS 适配器 SHALL 只执行 `boss --json --data-dir <本机配置目录> apply <security_id> <job_id>`；执行前 SHALL 用 `boss detail <security_id>` 验活，失效返回 `stale_job_reference`。`security_id` 与 `job_id` MUST 匹配 `^[A-Za-z0-9_-]{1,64}$`，MUST 用 argv 数组执行，MUST NOT 经过 shell。MUST NOT 调用 `batch-greet`/`greet`/`exchange` 或任何招聘者命令。

#### Scenario: 岗位引用过期

- **WHEN** `boss detail` 对 `security_id` 返回岗位不存在或参数失效
- **THEN** 结果 `stale_job_reference`，提示重新导入岗位；MUST NOT 用旧 id 直接 apply

#### Scenario: 写命令越界

- **WHEN** 意图要求执行 `batch-greet`、`greet` 或 `exchange`
- **THEN** 返回 `tool_not_allowed`，MUST NOT 启动子进程

### Requirement: BOSS 结果必须按七键信封映射

`ok=true` MUST 记为 `submitted`；`ALREADY_APPLIED` 记为 `already_applied`；`ACCOUNT_RISK`/`ENVIRONMENT_RISK`/`ENVIRONMENT_RISK_LOCKED`/`RATE_LIMITED` 记为 `blocked`；`ACTION_UNCONFIRMED` 或 `replay_safe=false` 记为 `unknown`；`AUTH_REQUIRED`/`AUTH_EXPIRED` 记为 `auth_required`。MUST NOT 把 `blocked`/`unknown` 冒充 `submitted`。

#### Scenario: 投递成功

- **WHEN** `boss apply` 返回 `ok=true`
- **THEN** 结果 `submitted`，写 `ApplicationEvent(stage=applied, outcome=submitted)` 与证据 hash

#### Scenario: 已经投过

- **WHEN** `boss apply` 返回 `ALREADY_APPLIED`
- **THEN** 结果 `already_applied`，不重试，页面显示「已投过」

#### Scenario: 平台风控

- **WHEN** `boss apply` 返回 `ACCOUNT_RISK` 或 `ENVIRONMENT_RISK_LOCKED`
- **THEN** 结果 `blocked`，停止执行，页面提示用户按 BOSS 官方页面恢复；MUST NOT 自动清锁或换通道重试

#### Scenario: 结果未知

- **WHEN** `boss apply` 返回 `ACTION_UNCONFIRMED` 或 `replay_safe=false`
- **THEN** 结果 `unknown`，提示 `boss me --section deliver` 核对；MUST NOT 自动重发

### Requirement: 领英写操作只允许 submit_easy_apply

领英适配器 SHALL 先调用 `get_easy_apply_form(job_id)` 读表单，再调用 `submit_easy_apply(job_id, answers, follow_company=false, confirm_submit=true)`。创建意图时 MUST 先预览：`apply.type=applied` 返回 `already_applied`，`external` 返回 `external_apply_not_supported`，`closed` 返回 `closed`，均不进入确认。`answers` MUST 按表单字段 label 传值，MUST NOT 推断或填默认值。只允许 `submit_easy_apply` 一个写工具；`save_job`/`dismiss_job`/`connect_with_person`/`send_message`/`reply_to_conversation` MUST NOT 被调用。

#### Scenario: 预览拦截

- **WHEN** `get_easy_apply_form` 在创建意图时返回 `apply.type=applied` 或 `external`
- **THEN** 直接返回 `already_applied` 或 `external_apply_not_supported`，不创建 `awaiting_confirmation` 意图

#### Scenario: Easy Apply 成功

- **WHEN** `submit_easy_apply` 返回 `submitted=true`
- **THEN** 结果 `submitted`，写 `ApplicationEvent(outcome=submitted)` 与证据 hash

#### Scenario: 写工具越界

- **WHEN** 意图试图调用 `save_job`/`dismiss_job`/`send_message`
- **THEN** 返回 `tool_not_allowed`，MUST NOT 调用该工具

### Requirement: 领英结果必须按工具返回映射

`submitted=true` MUST 记为 `submitted`；`submitted=false` 或 `section_errors` 记为 `failed`；`apply.type=external` 记为 `external_apply_not_supported`；`applied`/`closed` 记为 `already_applied`/`closed`；`form.complete=false` 记为 `needs_manual_review`。MUST NOT 用 `submitted=false` 或空结果冒充成功。

#### Scenario: 外部站点

- **WHEN** `get_easy_apply_form` 返回 `apply.type=external`
- **THEN** 结果 `external_apply_not_supported`，不提交，页面给出外部链接

#### Scenario: 表单没读完

- **WHEN** `form.complete=false`
- **THEN** 结果 `needs_manual_review`，确认页显示「表单未读完」；用户确认后仍以工具返回为准

#### Scenario: 提交被拒

- **WHEN** `submit_easy_apply` 返回 `submitted=false` 且 `section_errors` 非空
- **THEN** 结果 `failed`，记录 `section_errors`，MUST NOT 自动重试

### Requirement: 结果必须可核对且未知不自动重试

`ApplicationEvent` SHALL 增加 `outcome`、`evidence_hash`、`source_tool`、`source_tool_version`、`executed_at`、`verification_required`。`submitted`/`already_applied` 才写 `stage=applied`；`unknown` 写 `stage=applied` + `outcome=unknown` + `verification_required=true`，并 MUST 提示核对命令（BOSS `boss me --section deliver`，领英 `get_saved_jobs(stage="applied")`）。`blocked`/`failed` MUST NOT 冒充 `applied`。证据只存 canonical result 的 hash，MUST NOT 存答案原文、简历内容、Cookie 或 token。

#### Scenario: 成功落账

- **WHEN** 执行器回传 `submitted`
- **THEN** 事件 `outcome=submitted`、`stage=applied`、`evidence_hash` 非空、`executed_at` 有值

#### Scenario: 未知落账

- **WHEN** 执行器回传 `unknown`
- **THEN** 事件 `outcome=unknown`、`verification_required=true`，页面显示核对命令，MUST NOT 自动重发

#### Scenario: 失败不冒充成功

- **WHEN** 执行器回传 `failed` 或 `blocked`
- **THEN** 不写 `stage=applied`，页面显示原因与恢复动作

#### Scenario: 证据缺失

- **WHEN** 结果没有 `evidence_hash`
- **THEN** 云端拒绝落账并返回 `evidence_required`

### Requirement: 频率、并发与总开关必须双重执行

云端与执行器 MUST 同时执行限流：每用户每来源 60 秒最多 1 次写、每天 20 次；每设备同时最多 1 个活跃意图；批量请求 MUST 返回 `batch_not_supported`。`write_enabled` MUST 默认 `false`，按用户 + 来源显式开启；关闭后所有 `queued` 意图 MUST 取消，执行器 claim 返回 409 并停止。

#### Scenario: 60 秒内第二次

- **WHEN** 同一用户在 60 秒内对同一来源发起第二次投递
- **THEN** 返回 `rate_limited`，不创建意图

#### Scenario: 当日第 21 次

- **WHEN** 同一用户当天第 21 次投递
- **THEN** 返回 `daily_limit_reached`，不创建意图

#### Scenario: 总开关关闭

- **WHEN** 云端 `write_enabled=false`
- **THEN** `create_application_intent` 返回 `write_disabled`，执行器 claim 返回 409

#### Scenario: 批量投递

- **WHEN** 调用方一次提交多个岗位或要求「自动海投」
- **THEN** 返回 `batch_not_supported`，不创建任何意图

### Requirement: 执行器必须是固定白名单而非通用命令执行

执行器 MUST 只实现两个固定适配器：BOSS `apply` 与领英 `submit_easy_apply`。MUST NOT 接受云端传入的任意命令、shell 片段、`--data-dir`、`--cdp-url`、环境变量或文件路径。岗位 id MUST 正则校验；答案 MUST 按 JSON schema 校验；`resume_ref` MUST 由本机配置解析，云端只存别名 hash。设备 token MUST 哈希存储、可撤销；日志 MUST 脱敏手机号、邮箱、答案值和 Cookie。

#### Scenario: 注入岗位 id

- **WHEN** 云端传入 `job_id="123; rm -rf ~"`
- **THEN** 执行器返回 `invalid_job_id`，不执行任何命令

#### Scenario: 云端传 data-dir

- **WHEN** 意图里带 `data_dir` 或 `--cdp-url`
- **THEN** 执行器忽略并返回 `unexpected_field`，只使用本机配置

#### Scenario: 上传 Cookie

- **WHEN** 调用方要求把 BOSS Cookie 上传到云端
- **THEN** 返回 `cookie_not_accepted`，云端不接收

#### Scenario: 日志脱敏

- **WHEN** 执行器记录一次投递
- **THEN** 日志中不出现答案原文、手机号、邮箱、Cookie、设备 token

### Requirement: 失败必须给出可执行的恢复动作

执行器与云端 SHALL 区分 `bridge_offline`、`device_revoked`、`tool_not_installed`、`auth_required`、`blocked_risk`、`rate_limited`、`lease_expired`、`unknown`、`needs_manual_review`、`external_apply_not_supported`。每种失败 MUST 有用户可见文案与下一步命令；MUST NOT 用空列表或 `submitted=false` 冒充成功。

#### Scenario: 执行器离线

- **WHEN** 设备心跳超过 10 分钟未更新
- **THEN** 页面显示 `bridge_offline` 与 `fd-recruitment-bridge run`，不显示「已投递」

#### Scenario: 工具未安装

- **WHEN** 执行器找不到 `boss-agent-cli` 或 `linkedin-mcp-server`
- **THEN** 返回 `tool_not_installed`，给出安装/配置入口，不执行

#### Scenario: 登录过期

- **WHEN** BOSS 返回 `AUTH_REQUIRED` 或领英 MCP 返回认证错误
- **THEN** 返回 `auth_required`，提示在本机重新登录；MUST NOT 代登录

#### Scenario: 平台风控

- **WHEN** BOSS 返回 `ACCOUNT_RISK`/`ENVIRONMENT_RISK_LOCKED`
- **THEN** 返回 `blocked_risk`，提示按平台官方页面处理；MUST NOT 自动清锁或换通道

### Requirement: 页面必须诚实呈现本地执行与风险

方案页 MUST 只在「设备在线 + `write_enabled=true` + 来源已开启」时显示投递按钮；确认弹窗 MUST 展示精确岗位、公司、来源、工具名与版本、简历别名、答案摘要、风险提示；MUST 使用「本地工具，非官方接入，账号风险由用户承担」文案，MUST NOT 使用平台 logo 或「官方合作/已接入」。结果页 MUST 区分 `已投递`/`已投过`/`结果未知`/`被平台阻断`/`失败`；MUST NOT 展示批量投递、自动海投或无人值守队列。

#### Scenario: 设备离线

- **WHEN** 用户打开岗位卡但执行器离线
- **THEN** 投递按钮禁用，显示「本机执行器离线」与启动命令

#### Scenario: 风险提示缺失

- **WHEN** 确认弹窗没有「本地工具，非官方接入，账号风险由用户承担」
- **THEN** 判红并点名缺失文案

#### Scenario: 结果未知

- **WHEN** 页面收到 `outcome=unknown`
- **THEN** 显示「结果未知，请到 BOSS/领英核对」与核对命令，不显示「已投递」

#### Scenario: 批量入口

- **WHEN** 页面出现「批量投递」「自动海投」或岗位列表多选
- **THEN** 判红，说明本方案只支持单岗位逐次确认

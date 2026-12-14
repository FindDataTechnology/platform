# Design

## D1 连接方向：本机出站长轮询，云端不开入站

云端 `facet.finddatatech.cloud` 无法访问用户 Mac 的 `127.0.0.1`，也不应该要求用户做端口映射。执行器启动后用设备 token 向云端长轮询：

```
云端 fd-recruitment-mcp               本机 fd-recruitment-bridge
  application_intent 表                  claim loop (25s long-poll)
        │                                      │
        │  <── POST /v1/bridge/claim ──────────│  出站 HTTPS
        │  ── 200 {intent, lease} ───────────>│
        │                                      │ 校验 confirmation_token
        │                                      │ 调用 boss apply / MCP
        │  <── POST /v1/bridge/result ─────────│
        │  ── 200 {accepted} ─────────────────>│
        │  <── POST /v1/bridge/heartbeat ──────│  15s
```

- 执行器**不监听任何入站端口**；云端不能主动连本机。
- 长轮询 25 秒；无任务返回 204；网络断开指数退避（1/2/5/10/30 秒，上限 30 秒）。
- 同一设备只允许一个执行器实例；第二个实例启动时 `status` 返回 `bridge_already_running`。
- 执行器只访问云端；不访问 BOSS/领英的 API（那是本地 CLI/MCP 的事）。

## D2 组件与数据

| 组件 | 位置 | 职责 |
|---|---|---|
| `fd-recruitment-mcp` | 云端 | 四个 MCP 工具、一个 UI 确认端点、三个桥端点、意图状态机、确认 token、审计、限流 |
| `fd-recruitment-bridge` | 用户本机 | 配对、长轮询、租约、固定 allowlist、调用本地 CLI/MCP、回传结果 |
| `application_intent` | Postgres | 意图、payload hash、confirmation hash、lease、outcome |
| `application_event` | Postgres | 投递事件账本；本 change 增加 `outcome`/`evidence_hash`/`source_tool`/`source_tool_version`/`executed_at` |
| 确认弹窗 | `paas/facet/web` | 展示精确 payload、风险提示、勾选、确认/取消、结果；确认只走 UI 端点，不注册为 MCP 工具 |

`fd-recruitment-bridge` 不写云端数据库；它只通过 HTTP 端点读写自己的意图。云端不保存答案原文，只保存 `answers_hash` 与脱敏摘要；答案原文只存在于确认弹窗的一次性请求和执行器内存中。

## D3 配对与设备身份

1. 用户在云端 UI 点「连接本机」，`POST /v1/bridge/pairing-codes` 生成 8 位数字码（`secrets.randbelow(10**8)` 补零），10 分钟有效、一次性、绑定当前用户。
2. 本机运行 `fd-recruitment-bridge pair --server https://facet.finddatatech.cloud`，输入码；`POST /v1/bridge/pair` 返回 `device_id` 与 32 字节 `device_token`（base64url）。
3. 云端存 `device_token_hash = sha256(token + pepper)`；不存明文。`device_id` 是 UUID。
4. 本机存 token：macOS 用 `security add-generic-password -s fd-recruitment-bridge -a <device_id> -w <token>`；Linux/Windows 用 `keyring`；无 keyring 时写 `~/.config/fd-recruitment-bridge/credentials.json`，权限 600，启动时检查权限，不合格拒绝运行。
5. `fd-recruitment-bridge revoke` 调 `POST /v1/bridge/revoke`；云端把设备标 `revoked`，所有未领取意图取消；已领取的意图标记 `cancelled`，执行器下一次 claim 收到 401 后停止。
6. `fd-recruitment-bridge status` 显示设备 id、在线状态、最近心跳、已启用来源、工具版本、今日投递计数。

## D4 投递意图状态机

```
draft ──preview──> awaiting_confirmation ──confirm──> queued
                                               │
                                      claim ───┘
                                        │
                                      claimed ──start──> running
                                        │                 │
                                        │        ┌────────┼────────┐
                                        │        ▼        ▼        ▼
                                        │   succeeded   failed   unknown
                                        │
                                        └──lease_expired──> queued（仅无结果时）
```

- `create_application_intent(job_id, resume_ref, answers?)`：校验岗位存在、来源支持写、设备在线、`write_enabled`、限流；返回 `intent_id`、`preview`、`payload_hash`，状态 `awaiting_confirmation`。
- `confirm_application_intent(intent_id, payload_hash)`：**UI-only 端点，不注册为 MCP 工具**；校验 payload 未变、用户已勾选风险、设备仍在线；签发 `confirmation_token`，状态 `queued`。模型只能 `create`/`get`/`list`/`cancel`，不能代替用户点确认。
- `claim`：执行器带设备 token 领取；云端用 `SELECT ... FOR UPDATE SKIP LOCKED` 取一条 `queued`，写 `lease_id`、`lease_expires_at=now()+60s`，状态 `claimed`。
- `running`：执行器开始调用本地工具前上报；`heartbeat` 每 15 秒续租到 `now()+60s`。
- 终态：`succeeded`/`failed`/`unknown`/`cancelled`；终态不可再 claim。
- 租约过期：云端把 `claimed/running` 且 `lease_expires_at < now()` 的意图标 `queued`，但**仅当 `result` 为空**；如果执行器已经发出写操作但结果没回来，执行器必须先查平台再决定，不能由云端盲目重排。
- 同一设备同时只允许一个 `claimed/running`；同一 `(user_id, source, job_id, resume_ref_hash)` 只允许一个非终态意图。
- `cancel_application_intent` 只能取消 `draft`/`awaiting_confirmation`/`queued`；`claimed/running` 返回 `too_late_to_cancel`，由执行器在安全点停止。

## D5 逐次确认 token

`confirmation_token` 是 HMAC-SHA256 签名的紧凑 token，载荷：

```json
{
  "v": 1,
  "intent_id": "…",
  "user_id": "…",
  "device_id": "…",
  "source": "boss|linkedin",
  "job_id": "…",
  "resume_ref_hash": "…",
  "answers_hash": "…",
  "payload_hash": "…",
  "exp": 1760000000,
  "jti": "…"
}
```

- TTL 5 分钟；`jti` 一次性，云端存已用集合（Redis 或 Postgres `confirmation_used` 表），执行器回传结果时带 `jti`，云端标记已用。
- 执行器校验签名、`exp`、`device_id`、`payload_hash`；任何不匹配返回 `confirmation_invalid`，不执行。
- 确认页必须展示：岗位标题、公司显示名、来源、工具名 + 版本、简历别名、答案摘要（手机号/邮箱脱敏）、风险提示。用户勾选「我已知悉账号风险，确认投递」后按钮才可用。
- 页面按钮文案是「确认投递」，不是「OK」；二次确认弹窗不预勾选。

## D6 BOSS 适配器

固定命令（argv 数组，不经过 shell）：

```
boss --json --data-dir <bridge_config.data_dir> apply <security_id> <job_id>
```

- `security_id`、`job_id` 必须匹配 `^[A-Za-z0-9_-]{1,64}$`；不匹配直接 `invalid_job_id`，不拼命令。
- `--data-dir` 只来自本机配置，云端不能传；`--cdp-url`/`--browser-source` 也不来自云端。
- 执行前：`boss status` 本地检查；`AUTH_REQUIRED` → `auth_required`，提示 `boss login`；`ENVIRONMENT_RISK_LOCKED` → `blocked_risk`，提示用户在原页面确认后 `boss clean --risk-lock`（Agent 不自动清锁）。
- 解析 stdout 七键信封：
  - `ok=true` → `submitted`；`evidence_hash=sha256(canonical_json(data))`。
  - `error.code=ALREADY_APPLIED` → `already_applied`，终态。
  - `ACCOUNT_RISK`/`ENVIRONMENT_RISK`/`ENVIRONMENT_RISK_LOCKED`/`RATE_LIMITED` → `blocked`，带 `retry_after`；不重试，等用户处理。
  - `ACTION_UNCONFIRMED` 或 `error.details.replay_safe=false` → `unknown`；不重试，提示 `boss me --section deliver` 核对。
  - `AUTH_REQUIRED`/`AUTH_EXPIRED` → `auth_required`；提示 `boss login`。
  - `INVALID_PARAM` → `failed`；记录错误码，不改参数重试。
- 频率：执行器本地 60 秒冷却 + `--delay 30-60`；云端每来源 60 秒 1 次、每天 20 次。
- 不调用 `batch-greet`、`greet`、`exchange`、`chat`；只允许 `apply` 一个写命令。招聘者侧命令全部禁止。

## D7 领英适配器

MCP 客户端支持 stdio 与 streamable HTTP；默认连本机 `linkedin-mcp-server`（stdio 由 bridge 启动，或 HTTP `127.0.0.1:8000/mcp` + Bearer token 文件）。只允许两个工具：

1. `get_easy_apply_form(job_id)`：读表单；返回 `apply.type`、`form.steps[].fields[]`、`complete`。
2. `submit_easy_apply(job_id, answers, follow_company=false, confirm_submit=true)`：提交。

- `answers` 是字段 label → 值；值类型 `str|bool|list[str]`；不推断、不默认；必填字段缺答案时工具会拒绝，执行器映射为 `failed` + `section_errors`。
- `apply.type`：
  - `easy_apply` → 继续；
  - `external` → `external_apply_not_supported`（外部站点不在本系统填）；
  - `applied` → `already_applied`；
  - `closed` → `closed`;
  - `unknown` → `needs_manual_review`。
- `form.complete=false` → `needs_manual_review`，确认页必须显示「表单未读完，可能有未展示的必填项」；用户可强制继续，但执行器仍以工具返回为准。
- `submitted=true` → `submitted`；`submitted=false` 或 `section_errors` 非空 → `failed`；不重试。
- 只允许 `submit_easy_apply` 一个写工具；`save_job`/`dismiss_job`/`connect_with_person`/`send_message`/`reply_to_conversation`/`archive_conversation` 全部拒绝。
- 每次 `submit_easy_apply` 都会写回领英账号（即使 `confirm_submit=false`），所以确认页必须提前说明「这次操作会保存表单答案到你的领英账号」。

## D8 结果、证据与审计

`ApplicationEvent` 扩展：

| 字段 | 说明 |
|---|---|
| `outcome` | `submitted`/`already_applied`/`unknown`/`blocked`/`failed` |
| `evidence_hash` | `sha256` of canonical tool result（不含答案原文/PII） |
| `source_tool` | `boss-agent-cli` / `linkedin-mcp-server` |
| `source_tool_version` | 工具版本；BOSS 从 `boss schema` 或信封 `schema_version`，领英从 MCP `serverInfo.version` |
| `executed_at` | 执行器完成时间 |
| `verification_required` | `unknown` 时为 `true` |

- `submitted`/`already_applied` 才写 `stage=applied`；`unknown` 写 `stage=applied` + `outcome=unknown` + `verification_required=true`，页面显示「结果未知，请核对」。
- `blocked`/`failed` 不写 `stage=applied`，写 `stage=viewed` 或独立失败事件；页面显示原因与恢复动作。
- 核对命令：BOSS `boss me --section deliver`；领英 `get_saved_jobs(stage="applied")`。
- 审计表只存 hash、工具版本、错误码、时间；不存答案原文、简历内容、Cookie、token。

## D9 安全边界

- 固定 allowlist：BOSS 只 `apply`；领英只 `submit_easy_apply`；没有通用 `exec`。
- argv 数组，不拼 shell；job id 正则；答案 JSON schema；`--data-dir` 只来自本机配置。
- 云端不接收 Cookie、session token、密码、简历文件；只接收 `resume_ref` 别名。执行器把别名解析成本地路径/简历名。
- 设备 token 哈希存储、可撤销、可轮换；confirmation token 一次性；所有日志脱敏 `job_id` 可保留，手机号/邮箱/答案值打码。
- 执行器文件权限 600；Keychain 优先；启动时检查配置目录权限。
- 限流双重执行：云端拒绝超限；执行器本地再拒绝一次。
- `write_enabled` 默认 false；按用户 + 来源开启；云端 kill switch 立即把所有 `queued` 标 `cancelled`，执行器收到 409 后停止 claim。

## D10 失败模式与用户可见文案

| 失败 | 状态 | 页面文案 | 自动重试 |
|---|---|---|---|
| 执行器离线 | `bridge_offline` | 本机执行器离线，先运行 `fd-recruitment-bridge run` | 否 |
| token 被撤销 | `device_revoked` | 设备已撤销，重新配对 | 否 |
| 工具未安装 | `tool_not_installed` | 未检测到 `boss-agent-cli`/`linkedin-mcp-server` | 否 |
| 登录过期 | `auth_required` | 在本机重新登录后重试 | 否 |
| 平台风险码 | `blocked_risk` | 平台风控已触发，按提示处理；系统不会绕过 | 否 |
| 频率超限 | `rate_limited` | 60 秒/20 次限制，稍后再试 | 否 |
| 租约过期 | `lease_expired` | 执行器未在 60 秒内完成，已退回队列 | 仅无结果时 |
| 结果未知 | `unknown` | 平台结果未知，请到 BOSS/领英核对；系统不会自动重发 | 否 |
| 表单不完整 | `needs_manual_review` | 表单未读完，请人工检查 | 否 |
| 外部站点 | `external_apply_not_supported` | 该岗位跳转外部站点，本系统不代填 | 否 |

## D11 频率、并发与灰度

- 云端：每用户每来源 60 秒 1 次写、每天 20 次；每设备 1 个活跃意图；批量请求直接 `batch_not_supported`。
- 执行器：BOSS 本地冷却 60 秒 + CLI `--delay 30-60`；领英 60 秒；同一时刻只执行一个意图。
- `write_enabled` 默认 false；先在内部测试账号开启，用测试岗位跑通；再按用户开启。
- 指标：`intent_created`、`intent_confirmed`、`intent_submitted`、`intent_already`、`intent_unknown`、`intent_blocked`、`bridge_online`、`claim_latency_p95`、`execute_latency_p95`。
- 告警：`unknown` 比例 >5%、`blocked_risk` 连续 3 次、执行器离线 >10 分钟、确认后 5 分钟未领取。

## D12 真实验收

不能只跑 mock。首版验收用一个**测试岗位**：

- BOSS：用测试招聘账号在 BOSS 官方后台发布一个测试职位（或使用团队已有的测试职位），求职者测试账号投递一次；验证 `submitted`、`boss me --section deliver` 可见、`ApplicationEvent` 落账。
- 领英：用测试公司页发布一个 Easy Apply 测试职位；测试账号走 `get_easy_apply_form` → `submit_easy_apply(confirm_submit=true)`；验证 `submitted=true`、`get_saved_jobs(stage="applied")` 可见。
- 明确禁止：对真实雇主批量投递、用主账号做首次真实提交、在 CI 里跑真实写操作。
- 如果没有测试岗位，首版只验收 BOSS `apply` 的 **dry-run 等价**（`get_easy_apply_form`/`boss detail` + 确认页）并把真实提交标为 `blocked_pending_test_job`；不得用真实岗位替代。

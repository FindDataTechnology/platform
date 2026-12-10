# Proposal

## Why

`recruitment-source-connectors` 解决了「岗位怎么进来」，但没有解决「投递怎么真的发生」。云端 `facet.finddatatech.cloud` 跑在服务端，用户本机的 `boss-agent-cli`、`linkedin-mcp-server` 和登录态都不在云端；云端直接调 `boss apply` 或 `submit_easy_apply` 既不可达，也不应该持有用户的 Cookie。只做导入、让用户自己去平台点投递，等于方案只完成了一半。

现有两个本地工具已经具备真实的写能力，缺的只是「云端意图 → 本机执行 → 结果回传」这条链路：

- **BOSS 直聘**：`boss-agent-cli`（2,327 stars，MIT）的 `boss apply <sid> <jid>` 发起投递或立即沟通；重复投递返回 `ALREADY_APPLIED`；结果未知返回 `ACTION_UNCONFIRMED` 且 `replay_safe=false`；默认请求间隔 `30-60` 秒，实测 15 秒间隔第 3 次 `search` 就命中 code 37，30 秒两轮 6 次通过。它的 Agent 文档明确要求：只有用户在当前对话点名具体岗位、并在点击前再次确认，才可执行一次投递；不得建立外发队列或无人值守批量操作。
- **领英**：`linkedin-mcp-server`（4,405 stars，Apache-2.0）的 `submit_easy_apply(job_id, answers, follow_company, confirm_submit)` 可以填表并提交；`confirm_submit=false` 只填表并丢弃草稿，`confirm_submit=true` 才点 Submit；工具标注 `destructiveHint=true`、`idempotentHint=false`，且每次运行都会把答案写回领英账号（未提交也会保存 prefill）。`get_saved_jobs(stage="applied")` 可回读已投递列表。

平台条款和账号风险是真实的，但用户已经明确选择「提前说清楚、真的能用」。所以本 change 不再把写操作推回给用户手动完成，而是做一个**用户本机的常驻执行器**：云端只保存投递意图，执行器出站长轮询领取，用户在云端逐次确认后，执行器调用本机 CLI/MCP，结果回传并落账。风险在确认页一次说清，执行不静默、不批量、不重试未知结果。

## What Changes

- **新增 `fd-recruitment-bridge` 本机执行器**：Python 包 + CLI（`pair`/`run`/`status`/`revoke`），只出站 HTTPS 长轮询，不开入站端口；设备 token 存 macOS Keychain 或 600 文件；固定命令白名单，不执行任意 shell。
- **扩展 `fd-recruitment-mcp` 云端意图 API**：新增 `create_application_intent`、`get_application_intent`、`list_application_intents`、`cancel_application_intent` 四个 MCP 工具；`confirm_application_intent` 是 **UI-only** 端点，不注册为 MCP 工具，模型不能代替用户确认；桥侧另有 `claim`/`heartbeat`/`result` 三个内部 HTTP 端点，不暴露给模型。
- **配对与设备身份**：云端生成 8 位一次性配对码（10 分钟有效），`fd-recruitment-bridge pair` 换 32 字节设备 token；云端只存 `sha256(token)`；可随时 `revoke`；同一设备同时只允许一个活跃投递意图。
- **投递意图状态机**：`draft` → `awaiting_confirmation` → `queued` → `claimed` → `running` → `succeeded`/`failed`/`unknown`/`cancelled`；租约 60 秒、心跳 15 秒；租约过期且无结果才可重新入队；`unknown` 永不自动重试。
- **逐次确认**：`confirm_application_intent` 签发 5 分钟一次性 `confirmation_token`，绑定 `intent_id`、`job_id`、`resume_ref_hash`、`answers_hash`、`device_id`；页面必须展示岗位、公司、来源、工具、简历别名、答案摘要与风险提示，用户勾选「我已知悉账号风险」后才能确认；payload 变化即失效。
- **BOSS 执行适配器**：固定执行 `boss --json --data-dir <bridge 配置目录> apply <sid> <jid>`；解析七键 JSON 信封；`ok=true` → `submitted`，`ALREADY_APPLIED` → `already_applied`，`ACCOUNT_RISK`/`ENVIRONMENT_RISK`/`ENVIRONMENT_RISK_LOCKED`/`RATE_LIMITED` → `blocked`，`ACTION_UNCONFIRMED` 或 `replay_safe=false` → `unknown`，`AUTH_REQUIRED`/`AUTH_EXPIRED` → `auth_required`；不调用 `batch-greet`。
- **领英执行适配器**：连用户本机 MCP；先用 `get_easy_apply_form(job_id)` 读表单，再 `submit_easy_apply(job_id, answers, follow_company=false, confirm_submit=true)`；只允许这一个写工具；`submitted=true` → `submitted`，`submitted=false`/`section_errors` → `failed`，`apply.type=external` → `external_apply_not_supported`，`applied`/`closed` → `already_applied`/`closed`。
- **结果与审计**：`ApplicationEvent` 增加 `outcome`（`submitted`/`already_applied`/`unknown`/`blocked`/`failed`）、`evidence_hash`、`source_tool`、`source_tool_version`、`executed_at`；`unknown` 必须提示用户到 `boss me --section deliver` 或 `get_saved_jobs(stage="applied")` 核对，系统不自动重发。
- **频率与保险丝**：每来源 60 秒最多 1 次写、每用户每天 20 次；云端与执行器双重限流；`write_enabled` 默认 `false`，按用户 + 来源显式开启；批量投递、自动投递队列、 recruiter 群发一律拒绝。
- **页面**：只有「设备在线 + write_enabled + 来源已开启」才显示投递按钮；确认弹窗写「本地工具，非官方接入，BOSS/领英用户协议可能禁止自动化，账号可能被限制或封禁，风险由你承担」；结果页区分 `已投递`/`已投过`/`结果未知`/`被平台阻断`/`失败`；不出现「官方合作」「一键海投」。

## Capabilities

### New Capabilities

- `recruitment-local-executor`: 本机执行器的配对、出站轮询、投递意图状态机、逐次确认、BOSS/领英写适配器、结果审计、频率与安全边界。

### Modified Capabilities

无。`recruitment-source-connectors` 的只读合约不变；本 change 不经过它的 `local_mcp` 只读适配器，执行器是独立组件、独立 allowlist、独立审计。

## Impact

- 新包：`fd-recruitment-bridge`（`fd_recruitment_bridge/`、`pyproject.toml`、`tests/`、`fixtures/`、`README.md`），PyPI 名 `fd-recruitment-bridge`；不 vendor `boss-agent-cli`/`linkedin-mcp-server` 代码。
- 云端：`fd-recruitment-mcp` 新增四个 MCP 工具、一个 UI 确认端点与三个桥端点；Postgres 新表 `application_intent`，扩展 `application_event`；ArgoCD Application/values 与 secret（设备 token pepper、confirmation signing key）。
- 本机：`fd-recruitment-bridge` 配置 `~/.config/fd-recruitment-bridge/config.toml`，token 存 Keychain/600 文件；支持 macOS/Linux/Windows。
- 前端：`paas/facet/web` 的投递确认弹窗、结果状态、设备在线状态；`paas/web/src/components/domain/DomainSolutionView.tsx` 的方案页说明。
- 测试：配对/租约/状态机/限流的单测；BOSS 与领英的 fixture 矩阵；用测试账号 + 测试岗位跑一次真实投递（不得对真实雇主投递）。
- 依赖顺序：先 `recruitment-source-connectors`（岗位能进来）→ 本 change（投递能发生）；两者可并行开发，但页面联调以后者为完成条件。

## Risks

- **平台条款与账号风险**：两个工具都明确写自动化可能违反平台条款、账号可能被限制或封禁。缓解：确认页逐次披露；用户显式勾选；不批量、不静默、不重试未知结果；平台风险码立即停并锁存。
- **执行器成为高价值目标**：设备 token 可发起投递。缓解：token 只存哈希、可撤销、每次确认一次性 token、固定 allowlist、无入站端口、日志脱敏。
- **重复投递**：租约过期、网络中断、用户重复点击都可能重放。缓解：`(user_id, source, job_id, resume_ref_hash)` 唯一约束；`ALREADY_APPLIED`/`applied` 视为终态；`unknown` 不自动重试；确认 token 一次性。
- **工具接口漂移**：`boss-agent-cli` 的 `apply` 或 LinkedIn MCP 的 `submit_easy_apply` 可能改参数。缓解：适配器版本探测 + `source_tool_version` 记录；不兼容时返回 `tool_version_unsupported`，不猜参数。
- **简历选择**：BOSS `apply` 使用平台默认简历，不能由 `boss apply` 指定；领英可上传本地文件。缓解：BOSS 预检提示「请在 BOSS 设好默认简历」；领英用本地 `resume_ref` 别名，云端不存路径。
- **结果未知**：`ACTION_UNCONFIRMED`、`replay_safe=false`、浏览器中断都可能让结果不可判定。缓解：`unknown` 状态 + 核对命令 + 人工确认；绝不自动重发。
- **许可证**：不引入 GPL/AGPL；只通过 CLI/MCP 协议互操作，不复制实现。
- **用户误以为官方**：页面必须写「本地工具，非官方接入」，不使用平台 logo 或「官方合作」。

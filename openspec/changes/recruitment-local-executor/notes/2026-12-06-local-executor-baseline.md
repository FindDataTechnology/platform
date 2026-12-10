# 本地投递执行器：证据与设计基线（2026-12-06）

## 一、结论

用户要的是「真的可以投」，不是只导入岗位。云端服务不能执行用户本机的 CLI，也不应该持有用户 Cookie，所以必须有一个**用户本机的常驻执行器**：出站长轮询领取云端意图，用户逐次确认后调用 `boss-agent-cli` / `linkedin-mcp-server`，结果回传并落账。风险在确认页一次说清，不批量、不静默、不重试未知结果。

## 二、本地工具的真实写能力（证据）

### BOSS 直聘：`can4hou6joeng4/boss-agent-cli`

- 仓库：`https://github.com/can4hou6joeng4/boss-agent-cli`，2,327 stars、210 forks，MIT，Python ≥3.11，本地 CLI/MCP，90 个 MCP 工具，七键 JSON 信封。
- 投递命令：`boss apply <sid> <jid>`，文档原文「发起投递或立即沟通；重复记录返回 `ALREADY_APPLIED`；派发前失败与 `greet` 同样释放预约」。
- 结果未知：`ACTION_UNCONFIRMED`，`error.details` 带 `outcome_unknown: true` / `replay_safe: false`，不自动重发。
- 频率实测（`docs/platform-risk.md` 3.1）：15 秒间隔连续第 3 次 `search` 命中 code 37「您的环境存在异常」；30 秒两轮共 6 次通过；60/90 秒各 3 次通过；默认 `--delay 30-60`。
- Agent 授权边界（`docs/agent-quickstart.md`）原文：「默认只做搜岗、读取详情、管理本地候选池、导出本地报告和基于已确认事实的草稿。不得因用户泛泛表示『想找工作』就调用 `boss apply`、`boss greet`、`boss batch-greet` 或任何平台写操作。只有用户在当前对话点名具体岗位，并在点击前再次确认时，才可执行一次沟通或投递。每次外部动作后必须读取平台明确结果，再询问是否继续下一个；不得建立外发队列、无人值守批量操作、复用同一话术或重试结果不明的写操作。」
- 风险声明原文：「复用登录会话不等于授权发送消息、打招呼或投递」；「因不当使用产生的后果由使用者自行承担，与项目作者无关」。

来源：
- `https://github.com/can4hou6joeng4/boss-agent-cli`
- `https://github.com/can4hou6joeng4/boss-agent-cli/blob/master/docs/platform-risk.md`
- `https://github.com/can4hou6joeng4/boss-agent-cli/blob/master/docs/agent-quickstart.md`
- `https://github.com/can4hou6joeng4/boss-agent-cli/blob/master/docs/commands.md`

### 领英：`stickerdaniel/linkedin-mcp-server`

- 仓库：`https://github.com/stickerdaniel/linkedin-mcp-server`，4,405 stars，Apache-2.0，Python 本地 MCP，Patchright 复用浏览器登录态。
- `submit_easy_apply(job_id, answers, follow_company=False, confirm_submit=False)`：
  - `answers` 按 `get_easy_apply_form` 返回的字段 label 传值，类型 `str | bool | list[str]`；不推断、不默认。
  - `confirm_submit` 是唯一会点 Submit 的参数；不传时只填表、读回、丢弃草稿（但仍然会把答案保存到领英账号）。
  - 工具注解：`destructiveHint: true`、`idempotentHint: false`；源码 docstring 原文「Every run writes to the LinkedIn account, submitted or not: LinkedIn saves Easy Apply answers and prefills them into the next application, and an uploaded resume becomes the preselected one.」
  - 返回 `submitted` 字段；`section_errors` 表示表单没答完/草稿没丢弃。
- `get_easy_apply_form(job_id)`：只读表单，点 Next 只在领英接受预填值时继续；不输入、不点 Review/Submit、关闭时丢弃草稿。
- `get_saved_jobs(stage="applied")`：回读已投递列表；`stage` 取 `saved`/`in_progress`/`applied`/`archived`。
- README 风险原文：「LinkedIn's User Agreement prohibits automated access, and accounts using automated tools can be restricted or banned. Use at your own risk; there is no guarantee of account safety.」

来源：
- `https://github.com/stickerdaniel/linkedin-mcp-server`
- `https://github.com/stickerdaniel/linkedin-mcp-server/blob/main/linkedin_mcp_server/tools/job.py`
- `https://github.com/stickerdaniel/linkedin-mcp-server/blob/main/tests/fixtures/tool-contract/tools.json`
- `https://learn.microsoft.com/en-us/linkedin/talent/job-postings/api/overview?view=li-lts-2025-01`

## 三、平台条款与风险

- BOSS《招聘行为管理规范》9.1 禁止任何招聘管理系统、插件、外挂、工具或 ATS 接入；用户协议第四条禁止第三方工具获取平台信息。`https://about.zhipin.com/agreement/?id=postrules`、`https://about.zhipin.com/agreement/?id=registerprotocol`
- 领英 Job Posting API 官方写明不接受新伙伴；要接须走 Apply Connect 并签 API 协议。`https://learn.microsoft.com/en-us/linkedin/talent/job-postings/api/p4p-overview?view=li-lts-2026-03`
- 用户已在 2026-12-06 明确表示：「不要怕风险，提前说清楚就行，关键是要真的可以用。」本 change 据此把写路径做成 opt-in、逐次确认、明确披露，而不是默认关闭到不可用。
- 任何页面文案不得写「官方合作/已接入」；只能写「本地工具，非官方接入，账号风险由用户承担」。

## 四、为什么必须是本机出站执行器

- 云端 `facet.finddatatech.cloud` 访问不到用户 Mac 的 `127.0.0.1`；要求用户做端口映射不可接受。
- 云端不应持有 BOSS cookie / 领英 session；这些只在本机 CLI/MCP 的 profile 里。
- 出站长轮询（25 秒）穿过 NAT，不需要入站端口；设备 token 可撤销；固定 allowlist 避免把执行器变成远程 shell。
- 执行器只做两个动作：BOSS `apply`、领英 `submit_easy_apply`；其余全部拒绝。

## 五、状态机与安全设计

- 状态：`awaiting_confirmation` → `queued` → `claimed` → `running` → `succeeded`/`failed`/`unknown`/`cancelled`。
- 租约 60 秒、心跳 15 秒；租约过期且无结果才回 `queued`；`unknown` 永不自动重排。
- 确认 token：HMAC-SHA256、5 分钟、一次性 `jti`、绑定 `intent_id`/`device_id`/`source`/`job_id`/`resume_ref_hash`/`answers_hash`/`payload_hash`。
- 唯一约束：`(user_id, source, job_id, resume_ref_hash)` 非终态唯一；防止重复投递。
- 限流：每来源 60 秒 1 次、每天 20 次、每设备 1 个活跃意图；云端 + 执行器双重执行。
- 安全：设备 token 哈希、可撤销；argv 数组、无 shell；job id 正则；`--data-dir` 只来自本机配置；答案/简历/Cookie 不上云；日志脱敏。

## 六、真实验收方案

- BOSS：测试招聘账号在官方后台发布一个测试职位，测试求职账号投递一次；验证 `submitted`、`boss me --section deliver` 可见、`ApplicationEvent` 落账。
- 领英：测试公司页发布一个 Easy Apply 测试职位，测试账号走 `get_easy_apply_form` → `submit_easy_apply(confirm_submit=true)`；验证 `submitted=true`、`get_saved_jobs(stage="applied")` 可见。
- 禁止：对真实雇主批量投递、用主账号做首次真实提交、在 CI 跑真实写操作。
- 若没有测试岗位：首版只验收表单读取与确认页，真实提交标 `blocked_pending_test_job`，不得用真实岗位替代。

## 七、开放问题

1. BOSS `apply` 是否支持指定简历？当前命令只有 `<sid> <jid>`，设计假设使用平台默认简历；若不支持，确认页必须提示「先在 BOSS 设好默认简历」。
2. `boss-agent-cli` 的 `apply` 是否有 `--dry-run`？当前文档没有；首版依赖 `detail` + 确认页预演，真实提交一次完成。
3. 领英 MCP 的 `submit_easy_apply` 在 `form.complete=false` 时能否可靠拒绝？设计上以工具返回的 `section_errors` 为准，`needs_manual_review` 不自动提交。
4. 设备 token 的跨平台存储：macOS Keychain 优先；Linux/Windows 用 `keyring`，无 keyring 时 600 文件；是否需要 Windows Credential Manager 原生支持，待实现时定。
5. 结果未知的「人工核对」是否要支持在页面标记「已核对：已投递/未投递」？当前设计只写 `verification_note`，不改原始 `outcome`。
6. 是否允许 `boss greet` 作为独立意图？当前只允许 `apply`；`greet` 是沟通动作，风险和语义不同，建议另起 change。

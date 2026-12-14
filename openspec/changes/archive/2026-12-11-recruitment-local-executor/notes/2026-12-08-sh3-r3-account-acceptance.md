# 2026-12-08 sh3-r3：§8.7/§8.8 真实账号验收阻塞档案 + 账号到手后 20 分钟步骤包

> **分类**：两项均 **BLOCKED_ENV**；本轮未勾 `[x]`，未申请/登录任何真实平台账号，未做真实写操作，未对真实雇主投递。
> **交叉引用**（细节不重复贴全文）：
> - `notes/2026-12-07-blocked-execution-plan.md` §8.7 / §8.8（既有阻塞 checklist 与持有人）
> - `notes/2026-12-07-8.8-acceptance-prereqs.md` §1–§6（领英账号/岗位/MCP 启动/环境变量/安全细节）、§7（缺口表）
> **硬边界遵守**：未改产品源码、`fd-infra-deploy/**`、`paas/**`；未执行任何 git 写操作；仅在本 change 的 `notes/` 落盘。
> **tasks.md 处理**：按本轮校正，**未改** tasks.md；建议标注文字见附录 A，由 lane 负责人统一落盘。

---

## 0. 阻塞总览

| 任务 | 分类 | 缺什么（解除前提） | 谁能解 | 既有引用 |
|---|---|---|---|---|
| §8.7 真实 BOSS 验收（tasks.md:83） | BLOCKED_ENV | ① BOSS 招聘方企业端测试号；② BOSS 求职方个人测试号（与招聘号不同实体，非主力号）；③ 标题含 `TEST`/`测试`/`fd-recruitment` 的测试岗位；④ 独立 `data_dir` 的 CLI 登录会话；⑤ 非官方接入的书面风险许可 | 招聘平台账号/合规持有人 + 执行机持有人 | blocked-execution-plan.md §8.7 |
| §8.8 真实领英验收（tasks.md:84） | BLOCKED_ENV | ① 专用 LinkedIn 个人号（浏览器已登录）；② 公司主页 + Jobs 管理员权限；③ Easy Apply 测试岗位；④ `mcp-server-linkedin` 会话与 transport 配置；⑤ 书面风险许可 | 领英测试账号/公司主页管理员 + 执行机持有人 | 8.8-acceptance-prereqs.md §1–§7 |

**账号缺口证据**：`docs/TEST-ACCOUNTS.md:171`（BOSS 直聘 招聘方+求职方，"未提供，需人工申请"）、`:172`（LinkedIn 个人号+公司主页管理员，"未提供，需人工申请"）；表头与说明见 `:165`、`:167`。

**本轮自证**：上述两个账号当前均不可用；本 note 所有平台命令、SELECT、截图均为验收时待执行/待补占位，本轮没有任何真实输出可引。若主张 8.7/8.8 已通过，需同时拿出平台侧列表截图、账本 intent/events 两行记录、`evidence_hash` 复算一致——本轮三者皆无。

**交叉依赖提醒**：真实验收还要求云端 result/heartbeat 落账路由在线（见 TODO-2），该项与 §9.2 BLOCKED_DEPLOY 交叉；账号到位前不能视为 8.7/8.8 可独立解封。

---

## §8.7 BOSS 直聘真实验收（BLOCKED_ENV）

### 8.7.1 前置资源清单、持有人与解除条件

| # | 资源 | 持有人 | 解除判据 |
|---|---|---|---|
| R1 | BOSS 求职方个人测试号（非主力号，可扫码登录 CLI） | 合规/账号持有人 | 与 R2 为两个不同实体；`boss status` 返回已登录、无 `AUTH_REQUIRED` |
| R2 | BOSS 招聘方企业端测试号（可发岗位、可下架） | 合规/账号持有人 | 能在官方企业端后台发布并下架岗位 |
| R3 | 测试岗位：标题含 `TEST`/`测试`/`fd-recruitment`；记录 `job_id`、`security_id` | 招聘方操作 | 岗位在求职号 `search`/`detail` 可见；截图存档 |
| R4 | 独立 `data_dir`（CLI 凭证目录，与主力号隔离） | 执行机持有人 | 路径仅当前用户可读；验收后可整体删除 |
| R5 | 书面风险许可（非官方接入，写操作有封号风险） | 合规持有人 | 归档记录；执行前知情确认 |

既有 checklist 不再重贴，见 `2026-12-07-blocked-execution-plan.md` §8.7 checklist 1–6。

### 8.7.2 账号到位后 20 分钟命令级步骤

> 每条命令先 `export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`；CLI 凭据目录独立于 boss 的 `--data-dir`（`cli.py:23`）。

1. **隔离确认（~3 min）**：确认 R1/R2 非主力号、岗位非真实雇主；准备独立 `data_dir`（如 `~/.config/fd-recruitment-bridge/boss-test-data`）。
2. **求职号登录与预检**：
   ```bash
   boss --json --data-dir <data_dir> login      # 扫码，人工完成
   boss --json --data-dir <data_dir> status     # 只读预检
   ```
   预检 argv 由适配器固定生成：`boss --json --data-dir <data_dir> status`（`adapters.py:159-161`）；预检映射 `AUTH_REQUIRED/AUTH_EXPIRED → auth_required`、`ENVIRONMENT_RISK_LOCKED → blocked_risk`（`adapters.py:177-185`）。期望：信封 `ok` 或可继续；出现 auth/风险锁则停，不开 apply。
3. **招聘号发布测试岗位（官方企业端后台/App，人工）**：标题含测试标记；记录 `job_id`、`security_id` 与岗位 URL，截图。bridge 与 CLI 不允许执行招聘侧命令（`design.md:115`）；本机 CLI 的 recruiter 子命令清单见 TODO-5。
4. **岗位入账本**：经来源连接器把该岗位导入 `job_postings`，`source=boss`。意图创建以 `job_id` 反查岗位，查不到返回 `invalid_job_id`（`intents.py:43-48`）；`WRITE_SOURCES = ("boss", "linkedin")`（`intents.py:19`）。
5. **执行器配对**：
   ```bash
   fd-recruitment-bridge pair --base-url <cloud> --code <8位配对码>
   fd-recruitment-bridge status --base-url <cloud>
   ```
   配对：`cli.py:104-107`、`cli.py:28-45`；状态：`cli.py:48-65`。期望：本地存下 `device_id`/token，云端探活在线。
6. **创建并确认意图**：Web 确认页选测试岗位 → `create_application_intent(job_id, resume_ref, answers)`（`server.py:173-190`；意图构建 `intents.py:34-69`，payload 含 `job_id/source/resume_ref_hash/answers_hash` 与 `payload_hash`）→ 勾选风险确认 → confirm 端点 `POST /v1/application-intents/{id}/confirm`（`server.py:312`；守卫 `intents.py:216-235`：payload 未变、风险已勾选、设备在线）。期望：`state` 由 `awaiting_confirmation` → `queued`。
7. **执行一次（仅此一次写操作）**：
   ```bash
   fd-recruitment-bridge run --once --data-dir <data_dir> --boss-bin boss
   ```
   入口 `cli.py:99-102`、`cli.py:135-137`；运行时 `runtime.py:244-315`。日志期望：`claim_received`（`runtime.py:279`）→ `intent_executed`（`runtime.py:302-304`）→ `report_success`（`runtime.py:311`）。结果回传 `POST /v1/bridge/intents/{intent_id}/result`（`cloud.py:72-78`）。
   适配器内部流程：status 预检（`runtime.py:79-85`）→ `attempts>0` 时 deliver 查重（`runtime.py:87-92`）→ 固定 argv `boss --json --data-dir <data_dir> apply <security_id> <job_id>`（`runtime.py:94-95`；`adapters.py:123-135`；ID 字符闸 `adapters.py:12`）。
8. **核对**：平台侧（8.7.4）+ 账本侧（8.7.5），两处一致再判通过。

### 8.7.3 期望字段（信封 / outcome 映射 / 结果信封）

**七键信封**（`adapters.py:18`）：`{ok, schema_version, command, data, pagination, error, hints}`；解码校验 `adapters.parse_envelope`（`adapters.py:169-174`），缺键/坏 JSON 抛 `invalid_envelope`，不返回半截结果。

**outcome 映射**（`adapters.py:138-157`）：

| 信封条件 | outcome | error_code |
|---|---|---|
| `ok=true` | `submitted` | null |
| `error.code=ALREADY_APPLIED` 或 `data.status=ALREADY_APPLIED` | `already_applied` | null |
| `code ∈ {ACCOUNT_RISK, ENVIRONMENT_RISK, ENVIRONMENT_RISK_LOCKED, RATE_LIMITED}`（`adapters.py:20`） | `blocked` | 原 code |
| `code=ACTION_UNCONFIRMED` 或 `error.details.replay_safe=false` | `unknown` | code 或 `ACTION_UNCONFIRMED` |
| `code=INVALID_PARAM` | `failed` | `INVALID_PARAM` |
| `code ∈ {AUTH_REQUIRED, AUTH_EXPIRED}` | `failed` | `auth_required` |
| 其余 | `unknown` | code 或 `UNKNOWN` |

**结果信封**（`runtime.py:49-59`，七键含 `lease_id`）：`outcome` / `error_code` / `evidence_hash` / `source_tool` / `source_tool_version` / `executed_at` / `lease_id`。
- BOSS `source_tool="boss"`（`runtime.py:81`、`:112`）；`source_tool_version` 取信封 `schema_version`（`runtime.py:109`、`:112`）。
- **本次验收期望**：`outcome=submitted`、`error_code=null`、`evidence_hash` 非空、`source_tool="boss"`、`executed_at` 为 UTC ISO 时间。

### 8.7.4 平台侧核对命令、期望输出与截图占位

- **命令**：`boss --json --data-dir <data_dir> me --section deliver`（argv 生成 `adapters.py:164-166`）。
- **解析口径**：从 `data.delivered[]` 取 `job_id` 集合（`adapters.py:188-194`）。
- **期望输出**：信封 `data.delivered` 列表中包含本次测试岗位 `job_id`。
- **截图占位**：`evidence/2026-12-08-boss-deliver-<job_id>.png`（验收时补；确认页、执行器日志、deliver 列表各一张，对齐 `2026-12-07-8.8-acceptance-prereqs.md` §5.8 的留证要求）。

> ⚠️ **CLI 版本对齐核对点（先于真实投递）**：本机已装 `~/.local/bin/boss`（kabi-boss-cli，uv tools 脚本）。当前 `boss --help` 子命令面为 `applied`/`greet`/`me`/`recruiter`/`status`/`login`/`logout` 等——**没有 `apply` 子命令，`me` 也无 `--section` 选项**，与适配器假设的 `apply <sid> <jid>`（`adapters.py:135`）、`me --section deliver`（`adapters.py:166`）不一致；`fd-recruitment-bridge/README.md:38` 亦标注预检/复核命令未实现。真实验收前必须先确认被验收 CLI 版本与适配器对齐；若实际复核命令为 `boss applied --json`，需在适配器侧调整解析并回填本步骤（见 TODO-1）。

### 8.7.5 只读落账核验 SELECT（表/列名以代码为准）

**表结构证据**：
- `application_intent`（PG：`fd-recruitment-mcp/migrations/001_application_intent.sql:9-36`；SQLite 开发镜像：`store.py:66-83`）：`id, user_id, device_id, source, job_id, resume_ref_hash, answers_hash, payload_hash, state, confirmation_jti, lease_id, lease_expires_at, attempts, outcome, evidence_hash, error_code, created_at, confirmed_at, claimed_at, finished_at`。`outcome` 枚举 CHECK 见 migration `:26-29`；`evidence_hash` `:30`；`error_code` `:31`；三个时间戳 `:33-35`。
- `application_events`（`store.py:30-46`）：`event_id, job_id, stage, occurred_at, evidence, evidence_hash, created_at, outcome, source_tool, source_tool_version, executed_at, verification_required`；幂等唯一键 `(job_id, stage, occurred_at, evidence_hash)` `:44`；外键级联 `:45`。
- 连接：`FD_RECRUITMENT_DB`，默认 `recruitment.db`（`store.py:434-440`）。只读 `psql`/`sqlite3 SELECT`，禁止写。

```sql
-- :job_id 替换为本次测试岗位 job_id（PG 占位；SQLite 把 :job_id 改为 ?）
SELECT id, source, job_id, state, outcome, error_code, evidence_hash,
       source_tool, source_tool_version, executed_at, finished_at
FROM application_intent
WHERE job_id = :job_id ORDER BY created_at DESC;

SELECT event_id, job_id, stage, outcome, evidence_hash, source_tool,
       source_tool_version, executed_at, verification_required
FROM application_events
WHERE job_id = :job_id ORDER BY occurred_at DESC;
```

**期望落账**：
- intent 行：终态 `state=succeeded`、`outcome=submitted`、`error_code` 为空、`evidence_hash` 非空、`finished_at` 非空。
- events 行：`stage=applied`、`outcome=submitted`、`verification_required=0`（`store.py:43`；写账规则 `design.md:149`：`submitted/already_applied` 才写 `stage=applied`；`unknown` 才置 `verification_required=true`）。

**evidence_hash 复算口径**：
- bridge 侧 evidence = `json.dumps(整信封, sort_keys=True)`（`runtime.py:111`）；`evidence_hash = sha256(evidence.encode("utf-8")).hexdigest()`（`runtime.py:54`）。
- 服务端复算同一规范：`server.py:131-133`。验收时取落库 `evidence` 原文重算 sha256，与 `evidence_hash` 逐字符比对一致。
- 复核点：`design.md:108` 写的是 `sha256(canonical_json(data))`（仅 `data` 字段），代码以**整信封**为准；spec/impl 漂移见 TODO-4。

**反向自证**：若其实没投递，三处会同时露馅——① 平台 deliver 列表无该 `job_id`；② intent 行不会出现 `outcome=submitted`；③ events 无 `stage=applied` 行。任一缺失即判不通过，不得凭日志文字宣称已投。

### 8.7.6 收尾清理

1. 招聘号立即下架测试岗位（BOSS 官方企业端后台；本机 CLI 仅有 `recruiter job-close`，见 `boss recruiter --help`，bridge 禁用招聘侧命令 `design.md:115`）。
2. 求职号执行 `boss logout` 清本机凭证；删除独立 `data_dir`；不留 Cookie/token/简历答案原文。
3. 执行器设备 `fd-recruitment-bridge revoke`（`cli.py:68-91`）；账本测试行保留与否按合规要求。
4. 留证归档：截图、intent/events 查询结果、复算比对记录。

### 8.7.7 本轮反向自证（未做真验收）

本轮未登录 BOSS、未发布岗位、未触发 apply；8.7.2 步骤 2–8 的命令均未执行，8.7.5 两条 SELECT 无真实结果。tasks.md:83 保持 `[ ]`；解除需 8.7.1 的 R1–R5 全部到位并跑出 8.7.3–8.7.5 的期望结果。

---

## §8.8 LinkedIn 真实验收（BLOCKED_ENV）

### 8.8.1 前置资源清单、持有人与解除条件

| # | 资源 | 持有人 | 解除判据 |
|---|---|---|---|
| L1 | 专用领英个人测试号（浏览器已登录，非主力号） | 合规/账号持有人 | 与 L2 不同实体；MCP `--login`/`--import-from-browser` 会话有效，工具调用不返回 `auth_required` |
| L2 | 公司主页 + Jobs 管理员权限账号 | 主页管理员 | 能后台发布 Easy Apply 岗位并下架 |
| L3 | Easy Apply 测试岗位：`apply.type=easy_apply`，标题含测试标记；记录 `job_id` | 招聘方操作 | 外链跳转类（`external`）会被适配器拒绝（`adapters.py:72-73`、`:90-91`） |
| L4 | `mcp-server-linkedin` 会话 + transport 配置（stdio 或 streamable-http） | 执行机持有人 | 会话目录仅当前用户可读；HTTP token 文件 `chmod 600` |
| L5 | 书面风险许可（领英 User Agreement 限制自动化，测试号有封禁风险） | 合规持有人 | 验收一次即停，不批量、不循环 |

账号/岗位/MCP/环境变量/安全细节完整清单见 `2026-12-07-8.8-acceptance-prereqs.md` §1–§6；当前缺口表见其 §7，本 note 不重复贴。

### 8.8.2 账号到位后 20 分钟命令级步骤

1. **隔离确认（~3 min）**：L1/L2 非主力号；准备独立会话目录与 token 文件（prereqs §3.2、§3.3、§6）。
2. **浏览器登录个人号**：Chrome/Edge/Brave 中登录领英 L1。
3. **建立 MCP 会话**（二选一，prereqs §3.2）：
   ```bash
   uvx mcp-server-linkedin@latest --login                      # 显式登录，扫码/输密
   # 或
   uvx mcp-server-linkedin@latest --import-from-browser auto  # 复用已登录浏览器会话
   ```
4. **招聘方发布 Easy Apply 测试岗位**：公司主页后台勾选 Easy Apply，标题含 `TEST`/`测试`/`fd-recruitment`；从 URL 或 `search_jobs`/`get_job_details` 取 `job_id`（prereqs §2）。
5. **启动 MCP 并配置 bridge**（prereqs §3.3、§4）：
   - stdio：bridge 自行 spawn，无需额外进程；
   - streamable-http：先起独立服务（`--host 127.0.0.1 --port 8000 --path /mcp --http-token-file <600 权限文件> --tool-timeout 300 --log-level DEBUG`），再设 `FD_LINKEDIN_MCP_TRANSPORT` / `FD_LINKEDIN_MCP_HTTP_URL` / `FD_LINKEDIN_MCP_HTTP_TOKEN_FILE`。
6. **岗位入账本 + 执行器配对**：同 8.7.2 步骤 4–5；意图 `source=linkedin`（`intents.py:19`、`:46-48`）。
7. **创建并确认意图**：同 8.7.2 步骤 6；`resume_ref` 指向本地简历别名，answers 按表单 label 组装。
8. **执行一次**：`fd-recruitment-bridge run --once`。领英执行链路 `runtime.py:115-198`：冷却等待（`:136-138`）→ 建 MCP 客户端取版本（`:148-151`）→ `get_easy_apply_form(job_id)`（`:154`）→ `get_saved_jobs(stage="applied")` 查重（`:158-163`）→ 白名单校验（`:176`）→ `submit_easy_apply(..., confirm_submit=true)`（`:179`）。
9. **核对**：平台侧（8.8.4）+ 账本侧（8.8.5）。

### 8.8.3 期望字段（映射 / 结果信封）

**写工具白名单**：仅 `submit_easy_apply`（`adapters.py:23-24`；校验 `adapters.py:36-39`）；必备读/写工具 `get_easy_apply_form / submit_easy_apply / get_saved_jobs`（`adapters.py:29`）；禁用写工具清单 `adapters.py:25-28`。

**outcome 映射**（`adapters.py:81-106`）：

| 响应条件 | outcome | error_code |
|---|---|---|
| `section_errors` 非空 | `failed` | `section_errors` |
| `apply.type=external` | `external_apply_not_supported` | null |
| `apply.type=applied` | `already_applied` | null |
| `apply.type=closed` | `closed` | null |
| `submitted is True` | `submitted` | null |
| `form.complete=false` | `needs_manual_review` | `form_incomplete` |
| `submitted is False` | `failed` | `not_submitted` |
| `apply.type=unknown` | `needs_manual_review` | `unknown_apply_type` |
| 其余 | `unknown` | `unrecognized_result` |

**结果信封**同 `runtime.py:49-59`；领英 `source_tool="linkedin-mcp-server"`（`runtime.py:169`、`:184`）；`source_tool_version` 取 MCP `serverInfo.version`（`runtime.py:151`、`:184`）。
- **本次验收期望**：`outcome=submitted`、submit 响应 `submitted=true`、`error_code=null`、`evidence_hash` 非空、`executed_at` 为 UTC ISO。

### 8.8.4 平台侧核对命令、期望输出与截图占位

- **工具调用**：`get_saved_jobs(stage="applied")`（客户端封装 `linkedin_mcp.py:278-280`；执行期查重 `runtime.py:158`）。
- **匹配口径**：逐条比对 `job_id` 或 `source_job_id`（`runtime.py:161`）；容器键容忍 `jobs/entries/items/saved_jobs`（`adapters.py:109-120`）。
- **期望输出**：已投列表中包含本次测试岗位 `job_id`。
- **截图占位**：`evidence/2026-12-08-li-applied-<job_id>.png`（确认页、执行器日志、领英「已申请」列表各一张）。

### 8.8.5 只读落账核验 SELECT

表/列同 8.7.5（`application_intent` migration `001_application_intent.sql:9-36`；`application_events` `store.py:30-46`）。

```sql
SELECT id, source, job_id, state, outcome, error_code, evidence_hash,
       source_tool, source_tool_version, executed_at, finished_at
FROM application_intent
WHERE job_id = :job_id ORDER BY created_at DESC;

SELECT event_id, job_id, stage, outcome, evidence_hash, source_tool,
       source_tool_version, executed_at, verification_required
FROM application_events
WHERE job_id = :job_id ORDER BY occurred_at DESC;
```

**期望落账**：intent 行 `source=linkedin`、`state=succeeded`、`outcome=submitted`；events 行 `stage=applied`、`outcome=submitted`、`verification_required=0`、`source_tool="linkedin-mcp-server"`。

**evidence_hash 复算口径**：evidence = `json.dumps(submit_response, sort_keys=True, ensure_ascii=False)`（`runtime.py:181`）；hash 规范同 `runtime.py:54` 与 `server.py:131-133`。取落库 `evidence` 原文重算 sha256 比对一致。

**反向自证**：若其实没提交，三处同时露馅——① `get_saved_jobs(stage="applied")` 无该 `job_id`；② intent 行无 `outcome=submitted`；③ events 无 `stage=applied` 行。任一缺失即不通过。

### 8.8.6 收尾清理

1. 领英后台撤销/删除测试职位（prereqs §5.9）。
2. `uvx mcp-server-linkedin@latest --logout`；删除 `~/.linkedin-mcp/profile/`、HTTP token 文件；必要时清 `~/.linkedin-mcp/patchright-browsers/`（prereqs §6）。
3. bridge 设备 `revoke`；确认会话目录/缓存无残留 Cookie、token、简历答案原文。
4. 留证归档：截图、查询结果、复算比对记录。

### 8.8.7 本轮反向自证（未做真验收）

本轮未登录领英、未建岗位、未调用 `submit_easy_apply`；8.8.2 步骤 2–9 均未执行，8.8.5 SELECT 无真实结果。tasks.md:84 保持 `[ ]`；解除需 L1–L5 全部到位并跑出 8.8.3–8.8.5 的期望结果。

---

## 附录 A：建议 tasks.md 标注（本轮不写，交 lane 负责人落盘）

> 按校正要求，本 note 不直接编辑 tasks.md。负责人可在以下两行末尾按既有行内风格追加标注：

- **tasks.md:83（§8.7）** 末尾追加：
  `〔BLOCKED_ENV（需测试账号，见 notes/2026-12-08-sh3-r3-account-acceptance.md §8.7）〕`
- **tasks.md:84（§8.8）** 末尾追加：
  `〔BLOCKED_ENV（需测试账号，见 notes/2026-12-08-sh3-r3-account-acceptance.md §8.8）〕`

两行 `[ ]` 均不得勾成 `[x]`。

---

## TODO(未查) / 代码-规格漂移清单

- **TODO-1 BOSS CLI 版本对齐**：适配器 argv 假设 `apply <sid> <jid>`（`adapters.py:135`）与 `me --section deliver`（`adapters.py:166`）；本机 `~/.local/bin/boss`（kabi-boss-cli）当前子命令面为 `greet`/`applied`/`me`（无 `apply`，`me` 无 `--section`），`fd-recruitment-bridge/README.md:38` 亦标注预检/复核命令未实现。验收前需确认被验收 CLI 版本，或改适配器解析口径。
- **TODO-2 云端 result/heartbeat 路由未在当前检出注册**：`server.py:377-382` 仅注册 `pairing-codes` / `claim` / `confirm`；bridge 回传 `POST /v1/bridge/intents/{id}/result`（`cloud.py:72-78`）与 heartbeat（`cloud.py:61-70`）在服务端未见对应 handler；`README.md:32-33` 注明服务端端点只有客户端调用代码。落账闭环依赖该路由上线（与 §9.2 BLOCKED_DEPLOY 交叉）；账号到位后需先在 staging 验通 result 落账，再跑 8.7/8.8。
- **TODO-3 领英适配器函数接线待复核**：`runtime.py:155` 调 `adapters.map_get_easy_apply_form`、`:166` 调 `adapters.map_linkedin_form_outcome`、`:173` 调 `adapters.build_submit_easy_apply_args`、`:180` 调 `adapters.map_linkedin_submit_outcome`；当前检出 `adapters.py` 仅有 `map_linkedin_preview`（`:62`）与 `map_linkedin_outcome`（`:81`），四个被调函数未见定义。真跑前需复核领英链路接线完整性（与 r2/5.x 代码进度交叉）。
- **TODO-4 spec/impl 漂移**：① evidence_hash 口径：`design.md:108` 写 canonical `data` 字段，代码对整信封/整 submit 响应哈希（`runtime.py:111`、`:181`）；② `source_tool` 命名：`design.md:144` 写 `boss-agent-cli`，代码 BOSS 为 `"boss"`（`runtime.py:112`）；③ transport 默认：prereqs §4 写 stdio 默认，`runtime.py:143` 默认 `"http"`。对账以代码为准，spec 待回写。
- **TODO-5 BOSS 岗位发布路径**：本机 CLI `recruiter` 子命令仅有 `jobs`/`job-close`/`greet`/`chat` 等，无岗位发布/创建命令；测试岗位需在 BOSS 官方企业端网页/App 人工发布。账号到位后确认具体发布入口与下架入口。
- **TODO-6 账本导入路径**：8.7.2 步骤 4 / 8.8.2 步骤 6 要求岗位先入 `job_postings`（`intents.py:43-45`）；来源连接器导入链路（recruitment-source-connectors §7.1）本轮未验，验收前需确认测试岗位可被导入并带上 `source` 与 BOSS `security_id`。

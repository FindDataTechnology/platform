# §8.7/§8.8 真实账号验收 — 解除后 20 分钟步骤包最终入口（2026-12-08）

> 分类：两项 **BLOCKED_EXTERNAL**（外部账号 / 公司主页 / Easy Apply 测试岗位缺失；另含未关闭的代码/部署前置 gate，见下）。
> 本 note 只做**入口与解除 gate 清单**，命令级步骤、期望字段、SELECT、清理步骤全部复用既有档案，不重复贴全文。
> tasks.md:83 / :84 保持 `[ ]`，勾选由主控统一核证；本 note 不改 tasks.md。

## 1. 步骤包入口（账号/gate 全部就位后按此执行）

| 任务 | 20 分钟命令级步骤包 | 前置 checklist | 账号缺口登记 |
|---|---|---|---|
| §8.7 BOSS 真实验收（tasks.md:83） | `notes/2026-12-08-sh3-r3-account-acceptance.md` §8.7（入口 8.7.2；期望字段 8.7.3；平台核对 8.7.4；落账 SELECT 8.7.5；清理 8.7.6） | `notes/2026-12-07-blocked-execution-plan.md` §8.7 checklist 1–6 | `docs/TEST-ACCOUNTS.md` §九 EXT-BOSS-8.7 |
| §8.8 领英真实验收（tasks.md:84） | `notes/2026-12-08-sh3-r3-account-acceptance.md` §8.8（入口 8.8.2；期望字段 8.8.3；平台核对 8.8.4；落账 SELECT 8.8.5；清理 8.8.6） | `notes/2026-12-07-blocked-execution-plan.md` §8.8 checklist 1–6；资源/环境变量/安全细节 `notes/2026-12-07-8.8-acceptance-prereqs.md` §1–§7 | `docs/TEST-ACCOUNTS.md` §九 EXT-LI-8.8 |

## 2. 开工前必须全绿的解除 gate（任一未清，20 分钟包不启动）

### G1 外部账号/岗位/许可（BLOCKED_EXTERNAL，账号持有人提供）
- BOSS：招聘方测试号 + 求职方测试号（两个不同实体、非主力号）+ 测试岗位（`job_id`/`security_id`）+ 独立 `data_dir` + 书面风险许可（R1–R5，r3 note 8.7.1）。
- 领英：专用个人号 + 公司主页/Jobs 管理员 + Easy Apply 测试岗位（`apply.type=easy_apply`）+ MCP 会话/transport 配置 + 书面风险许可（L1–L5，r3 note 8.8.1）。

### G2 代码/部署前置（2026-12-08 本机复核，当前未关闭）
- **G2-a BOSS CLI 版本对齐**（r3 TODO-1）：本机 `boss` CLI 0.3.5 子命令面为 `applied/greet/chat/login/logout/me/recruiter/search/show/detail/status` 等，**无 `apply` 子命令**；`me` 仅有 `--json/--yaml`，**无 `--section`**。适配器假设的 `apply <security_id> <job_id>`（`adapters.py:135`）与 `me --section deliver`（`adapters.py:166`）与现 CLI 不一致。验收前须确认被验收 CLI 版本，或调整适配器解析口径并回填步骤包。
- **G2-b 云端 result/heartbeat 落账路由**（r3 TODO-2，与 §9.2 BLOCKED_DEPLOY 交叉）：当前检出 `fd-recruitment-mcp/server.py:377-381` 仅注册 `pairing-codes` / `claim` / `confirm` 三条路由；bridge 回传 `POST /v1/bridge/intents/{id}/result`（`cloud.py:72-78`）与 heartbeat（`cloud.py:61-70`）在服务端无对应 handler。账号到位前须先在 staging 验通 result 落账闭环，再跑 8.7/8.8。
- **G2-c 领英适配器函数接线**（r3 TODO-3）：`runtime.py:155/166/173/180` 调用 `map_get_easy_apply_form` / `map_linkedin_form_outcome` / `build_submit_easy_apply_args` / `map_linkedin_submit_outcome`；当前 `adapters.py` 仅定义 `map_linkedin_preview`（:62）与 `map_linkedin_outcome`（:81），四个被调函数未见定义。真跑前须补齐并补单测。
- **G2-d 测试岗位入账本链路**（r3 TODO-6）：验收步骤要求岗位先入 `job_postings`（`source=boss|linkedin`）；来源连接器导入链路本轮未验，验收前须确认测试岗位可导入并带 `source` 与 BOSS `security_id`。

## 3. 通过判据（两处一致才判通过，不得凭日志文字宣称已投）

- 平台侧列表可见本次测试岗位 `job_id`（BOSS 已投递列表 / 领英 `get_saved_jobs(stage="applied")`）；
- 账本 `application_intent` 终态 `outcome=submitted`、`evidence_hash` 非空、`finished_at` 非空；`application_events` 有 `stage=applied` 行；
- 落库 `evidence` 原文重算 `evidence_hash` 与库内值逐字符一致；
- 三处任一缺失即判不通过。截图、查询结果、复算比对记录归档到 `evidence/`。

## 4. 本轮边界（2026-12-08）

- 未申请/登录任何真实平台账号，未发布岗位，未触发真实写操作；未对真实雇主投递。
- 本机既有 boss cookies 登录态已过期且非测试号，未复用；`~/.linkedin-mcp/` 不存在；无 `FD_LINKEDIN_*`/`BOSS_*` 环境变量。
- G2-a/G2-b/G2-c/G2-d 为代码/部署侧待办，不属外部账号阻塞；解除顺序：先清 G2 前置，再由 G1 账号到位启动 20 分钟包。

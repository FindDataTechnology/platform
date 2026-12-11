# Design

## Context

现状：`fleet-packs/tide` 把六个岗位直接物化为六个常驻成员，`orchestration.mode=pipeline` 串五条 handoff；一波的执行时间被岗位回合和上下文重注入占据。`paas/lib/wave-ledger.js` 只有簇级 `wave_claims`，领取是「查询 active 再插入」，没有数据库唯一约束、没有心跳/过期/重试；worker 死亡后记录停在 active。已发布的 roles v3 / fleet v5 manifest 里，六岗 agent 只有 `id/name/description/persona`，没有 `resources.mcpTools` 与 `harness`，`skills` 为空。

可复用的既有能力：`paas/agent-runner/harness/acp.js` 已实现 ACP（`session/new`、`session/prompt`、`session/cancel`、`session/resume`、模型切换），但 `perSessionPersona:false`、`asks:false`；`paas/server/worker-slots.js` 已有 FIFO 队列、槽位、watchdog、persona 亲和与 `CELL_TASK_WORKER_MAX`；`task-contract` 定义 Run Card，`work-claim-lease` 定义工作台租约，`agent-turn-claim` 定义 attempt claim/心跳/过期与封闭终态，`worker-leasing` 定义长驻 worker 从队列领取。

## Goals / Non-Goals

**Goals:**

- 把一波的串行岗位链压成「1 conductor + N 个并行 ACP worker + 确定性 gate」，handoff 从 5 次降到 0–2 次。
- 任务级领取：同一 task 的 active lease 由存储层唯一性保证，带心跳、过期回收、attempt 计数。
- 复用既有 Run Card、工作台租约与 attempt claim，不另造任务/租约词汇。
- pack 的岗位工具面与 harness 真正落到 manifest，而不是只写在 persona。

**Non-Goals:**

- 不新写执行器、调度器、会话构建器；不替换 `worker-slots` 与 ACP 适配器。
- 不改 openspec 的 change/spec/archive 语义。
- 不在第一刀里做 fd-memory 的 `dev` 领域键与完整投影；那是独立的平台发布。
- 不做跨 cell 的分布式 claim；本设计只覆盖单 cell 单写者。
- 不做代码质量评测；评测仍归元线 C。

## Decisions

### D1 权限角色与运行时拓扑分离

六个岗位保留为权限/审计角色（谁可以合并、谁可以审、谁可以提案），但运行时只物化 conductor、ACP worker 与 gate。替代方案是保留六岗常驻、优化每岗 prompt；它不解决串行 handoff 的结构性成本，否决。

### D2 任务粒度：change 或文件不相交切片

一个任务对应一条 change；当簇内 change 的文件白名单不相交时，可拆成多个切片并行。簇仍是粗粒度互斥单位；文件相交的切片保持串行。替代方案是「每文件一个任务」，粒度过细、台账与证据开销超过收益；「只按簇」则没有并行，否决。

### D3 默认 offer-claim，assign 是显式例外

调度计算 eligible set、优先级、WIP；worker 只能领 offered。默认 `offer-claim` 兼顾弹性与抗 worker 死亡；`assign` 只用于 hotfix 或必须固定顺序的波次，并记录理由。替代方案：纯 push 需要调度知道 worker 存活与吞吐，容易空转；纯 pull 允许 worker 绕过 WIP/优先级，否决。

### D4 台账放 `fleets.db`，复用工作台租约与 attempt claim

新增 `task_ledger`（任务卡、状态、attempt、证据引用）与 `task_claims`（lease、心跳、终态）；对 `(task_id) WHERE status='active'` 建 partial unique index。互斥单位按 `work-claim-lease` 是工作台（worktree），不是 task 或岗位；attempt 的终态词表按 `agent-turn-claim`（`ok/failed/interrupted/cancelled/lease_expired`）。替代方案：复用 `wave_claims` 做任务台账——它缺唯一约束、心跳与 attempt，且簇级语义会阻碍并行；fd-memory 做权威——MCP 往返、非事务，无法做 compare-and-set。否决。

### D5 复用 worker 池与 ACP，不新写调度

`worker-slots` 的 FIFO、槽位、watchdog、persona 亲和与 `CELL_TASK_WORKER_MAX` 直接承载 tide 任务；一个任务一个 ACP session，`session/new {cwd=worktree}` + `session/prompt`。ACP 不提供 per-session persona，所以 persona/工具面必须在 worktree 物化（`materializeAcpWorkspace`）；ACP 不提供 `asks`，所以升级写台账/decision 面。

### D6 审核/验证先跑确定性 gate

CI、探针、文件白名单、`openspec validate --strict` 是机器判据，先跑；只有 spec 歧义、方案分叉、验收不明才起短 ACP 审核/验证 session。实施者不得自证；审核/验证用独立 attempt，读实施证据与分支，不占实施工作台。

### D7 pack 真声明与拓扑声明

`tide-coding-roles` 改成 conductor / worker / gate 三个运行时 preset（六个权限标签保留在 fleet 成员表），`agents[].resources.mcpTools` 与 worker 的 `harness: "claude-code"` 必须写进 manifest；`orchestration.mode` 从 `pipeline` 改成 `supervisor`，撤掉五条 handoff 边。发布前用 `check_tool_names.py` 与 `validate_manifest.py` 对拍，防止「清单绿、制品没有」。

### D8 记忆只做投影

SQLite 台账是权威；fd-memory 在状态转换时写 `tide` 领域页（wave/change），用于召回与叙事。`dev` 领域键与 shared/own 运行时作用域各自作为独立平台变更：`fd-memory-dev-domain`（词表扩展 + 投影）与 `pack-memory-scope-runtime`（`store.home`/`read.scope`/`write.authority` 真执行）；第一刀不阻塞在它们上面，但 pack 的 `memory` 块必须显式声明，不靠默认。

### D9 技能随包发布，不靠 persona 口令

pack 的 `skills` 是内联对象（`name/description/content`），`resources.skills` 按岗位收窄；`materializeAcpWorkspace` 会把 `descriptor.skills` 写成工作台的 `.claude/skills/<name>/SKILL.md`。因此 `tide-openspec-workflow` 必须作为 pack 技能发布，六岗通过 `resources.skills` 引用；技能缺失或物化失败时，开波/领取必须 fail-loud。替代方案是依赖目标仓自己的 `.claude/skills/openspec-*`——不可靠：worktree 可能是另一个仓、可能没有该目录，而且不可搬运；否决。技能正文草案见 `notes/tide-openspec-workflow.md`。

### D10 工具面按证据职责，不按岗位名

开源参照：Claude Code subagent 的 per-agent `tools`/`mcpServers`/`skills`；LangGraph 的 supervisor + handoff；CrewAI 的 per-agent tools 与默认关闭的 `allow_delegation`；MetaGPT 的角色专属动作；Aider 的 architect/editor 分离。结论：conductor 只有派发/只读舰队/看板，proposer 只有 change 写入与搜索，worker 只有代码+浏览器交互，reviewer/verifier 只读（verifier 可浏览器），steward 只有合并/归档/看板。`fleet`/`fleet-architect` 的自动 bridge 行必须再按角色收窄，否则 worker 能拿 `fleet_apply`；内置工具面用 `resources.toolFace` 落 `.claude/settings.json`。两处平台修复分别见 `scope-fleet-bridge-by-role` 与 `acp-readonly-role-tool-face`。逐岗矩阵见 `notes/role-tooling-research.md`。

### D11 浏览器优先 Playwright MCP，真身份另走 CDP 或人工

平台已有 `playwright` MCP（`@playwright/mcp@0.0.80`，headless，`BROWSER_CDP_ENDPOINT` 可 attach 远程浏览器），工具名 `mcp__playwright__*`；reviewer 只读、worker/verifier 可交互，默认禁 `browser_evaluate`/`browser_run_code`。`browser-use` 是自主 Python browser agent，适合探索型研究，不作为确定性验收工具。`ego-browser` 在当前 cell 不可调用，不能当默认工具面；真身份验收走 `BROWSER_CDP_ENDPOINT` 或 `request_input` 让人登录，缺供给时 `BROWSER_NOT_WIRED`。

### D12 第三方技能按岗位挑选，随包带 files

不整包安装 Superpowers/gstack：整包会自动触发并改变全局行为。按岗位挑 2–3 个文本技能（proposer 用 `brainstorming`/`grill-me`，worker 用 TDD/`systematic-debugging`，reviewer 用 `requesting-code-review`，verifier 用 `verification-before-completion`，steward 用 `finishing-a-development-branch`），pin commit、保留 license，并按 `pack-skill-provenance` 写 `origin/revision/license`。`webapp-testing` 这类带 `scripts/with_server.py` 的技能，用 pack 的 `skills[].files`（最多 64 文件/2MB）随包发布；ACP 整树物化由 `acp-skill-package-trees` 修。**当前 ACP 物化只写 `SKILL.md`，不写 `files`**，所以第一刀只进纯文本技能；5.9 补全后再进脚本型技能。选型表见 `notes/open-source-skill-packs.md`。

## Risks / Trade-offs

- [并发双领] → partial unique index + 并发负向测试；删除应用层「先查后插」的唯一依赖。
- [ACP session 崩溃被记成代码失败] → 统一走 `interrupted`/`lease_expired`，任务回 ready，不进失败率分母。
- [审核失去独立性] → 审核/验证独立 attempt、独立工具面；实施 session 不得写审核结论。
- [persona 未物化导致 worker 跑错角色] → session 启动前校验 worktree 的 CLAUDE.md 与任务卡角色一致；缺失即拒绝领取。
- [cell 单写者限制] → 明确不做跨 cell claim；多 cell 各自台账，跨 cell 只做只读汇总。
- [WIP 饥饿] → 只 offer WIP 内的任务，队列按优先级 + FIFO；读面给出排队原因。
- [六岗权限被 conductor 吸收] → manifest 保留六角色与权限表；conductor 合并必须以 gate 证据为前提。
- [pack 升级影响存量] → 新版本包独立；旧包仍按旧拓扑运行，不强制迁移。

## Migration Plan

1. `CREATE TABLE IF NOT EXISTS` 新增 `task_ledger` / `task_claims`；旧 `wave_claims` 保留。
2. 新波次写任务台账；存量波次继续用簇级 claim，读面兼容两种。
3. `CELL_TASK_WORKER_MAX=0` 保持串行路径；设为 N 启用池。回滚只需把池关回 0，任务台账保留只读。
4. pack 发新版本；旧安装不强制升级。

## Open Questions

- `dev` 领域键最终用 `wave`/`change` 两个键，还是收敛成一个 `case` 键；等平台词表变更时定，不影响第一刀。
- 审核/验证的 gate 是否全部脚本化，还是保留一个短 ACP 审核 session 处理歧义；按实测的误判率决定。

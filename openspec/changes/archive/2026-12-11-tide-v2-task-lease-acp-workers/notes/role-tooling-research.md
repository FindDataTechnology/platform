# 潮汐六岗工具与技能配置调研

日期：2026-12-08。范围：`tide-v2-task-lease-acp-workers` 的运行时角色（conductor、proposer、worker、reviewer、verifier、steward）。结论先行：**不要给六岗同一套工具面；按「这个岗位要产出什么证据」发工具，而不是按岗位名发工具。** 浏览器只发给需要看界面的实施/审核/验证三岗，且审核默认只读。

## 一、开源参照：五种成熟做法

| 项目 | 做法 | 对潮汐的用法 |
|---|---|---|
| Claude Code subagents | 每个 subagent 单独声明 `description`、`tools` 允许列表、`mcpServers`、`skills` 预加载；可只给 Read/Grep/Glob，也可按 MCP server 整体授权 | 直接对应 pack 的逐岗 `resources.skills` / `resources.mcpServers` / `resources.mcpTools`；内置工具也要逐岗收窄，不能六岗同面 |
| LangGraph supervisor / handoffs | 一个 supervisor 路由，worker 作为节点或用 handoff 工具交接；官方现在更推荐把子 agent 包成工具（subagents pattern） | 对应 v2 的 conductor + N 个 ACP worker；不要让六岗互相 handoff 成网状 |
| CrewAI | 每个 Agent 有自己的 `tools` 列表；`allow_delegation` 默认 False，只有协调者打开 | 对应「只有 conductor 能派发/转交，worker 只能领 offered」；默认关闭互相委派 |
| MetaGPT | 角色按 SOP 配不同动作与工具：PM 用搜索，Engineer 用 Editor/Terminal/CodeReview；产物是结构化文档，不是聊天 | 对应 proposer 给 websearch、implementer 给代码工具、reviewer 给只读 diff/CI；change 是结构化信封 |
| Aider architect/editor | 把「推理/规划」与「编辑/落盘」拆成两个角色或两个模型，规划者不直接改代码 | 对应 proposer 只写 change、implementer 只按 tasks 改代码；不要让提案岗顺手把实现做了 |
| OpenHands / Playwright MCP | 浏览器是可选 ToolSet，可按需只注册子集；Playwright MCP 用结构化 accessibility snapshot，不靠截图猜 | 对应 implementer/verifier 的 `playwright` 工具面；reviewer 只读快照；默认禁用 `browser_evaluate` / `browser_run_code` |

来源：
- Claude Code subagents: https://code.claude.com/docs/en/sub-agents
- LangGraph handoffs: https://docs.langchain.com/oss/python/langchain/multi-agent/handoffs
- CrewAI agents/tools: https://docs.crewai.com/en/learn/customizing-agents
- MetaGPT multi-agent: https://docs.deepwisdom.ai/v0.7/zh/guide/tutorials/multi_agent_101.html
- Aider architect/editor: https://aider.chat/2024/09/26/architect.html
- OpenHands browser toolset: https://docs.openhands.dev/sdk/guides/agent-browser-use
- Playwright MCP: https://playwright.dev/
- OpenAI Agents SDK（per-agent MCP/handoffs/guardrails）: https://openai.github.io/openai-agents-python/mcp/
- ACP `session/new` 带 `mcpServers`: https://agentclientprotocol.com/protocol/schema

## 二、本平台已经有的工具面

### MCP

| MCP | 工具 | 适用 |
|---|---|---|
| `fd-memory` | `memory_query` / `memory_read_page` / `memory_write_page` / `memory_handoff_begin` / `memory_handoff_accept` | 全部岗位；reviewer 只读 |
| `fleet` | `report_status` / `escalate` / `dispatch_post` / `decision_queue` / `decision_resolve` / `decision_escalate_to_owner` / `auditor_submit_verdict` | conductor/steward 用派发与决策；worker/reviewer/verifier 只留报数与升级 |
| `fleet-architect` | `fleet_list` / `fleet_spec_read` / `fleet_draft` / `fleet_apply` / `fleet_turns_read` / `guidance_list` / `guidance_submit` | 只给 conductor 的只读三件；`fleet_apply`/`fleet_draft` 不给任何执行岗 |
| `playwright` | `browser_navigate` / `browser_snapshot` / `browser_find` / `browser_click` / `browser_type` / `browser_take_screenshot` / `browser_wait_for` 等；`browser_evaluate`/`browser_run_code` 默认不给 | implementer 全交互；reviewer 只读；verifier 全交互但默认禁 evaluate |
| `websearch` | `web_search` / `web_read` | proposer 做外部依据；implementer 查文档；其他不给 |
| `board-read` | `board_read` | conductor/steward 查看板 |
| `input-request` | `request_input` | 需要人登录/拍板/补材料时；verifier 真身份登录、conductor 超 WIP 拍板 |
| `actions-mcp` | `propose_action` | 本轮不给；潮汐没有跨面写动作 |
| `notify` / `handoff` | 通知/转人工 | 本轮不给；团队内部用 `fleet.escalate` |

**关键事实：`fleet` 和 `fleet-architect` 是 ACP 舰队的自动 bridge 行**（`paas/agent-runner/fleet-bridge-rows.js`），当前对所有成员都挂，且不经过 `resources.mcpTools` 收窄。也就是说，如果不改，worker 也能拿到 `fleet_apply`。这是权限漏洞，不是配置偏好。

### 浏览器

- 平台已有 `playwright` MCP：`@playwright/mcp@0.0.80` + chromium，headless；`BROWSER_CDP_ENDPOINT` 可 attach 远程已登录浏览器；`BROWSER_LANE=off` 或 runtime 缺失时整条省略（`paas/server/browser-mcp.js`、`paas/platform.bundle.json`）。
- `ego-browser` 在六岗 persona 里被点名，但当前执行环境 `command -v ego-browser` 失败，**不能当作默认工具面**。真身份验收只有两条可靠路径：① 部署设置 `BROWSER_CDP_ENDPOINT` 接一个已登录浏览器；② `request_input` 让人完成登录/扫码，再把会话交给验证岗。没有这两条时，验证岗必须 fail-loud，不能说「跑过了」。
- `browser-use` 是 MIT 开源浏览器 agent，但它是自主写 Python 的 browser agent，适合探索型研究，不适合作为确定性验收工具；验收用 Playwright 的结构化快照更稳。

### 技能

- 仓内已有 `openspec-propose` / `apply-change` / `archive-change` / `sync-specs` / `explore` 五份完整 skill（`.claude/skills/` 与 `.agents/skills/`），但 pack 的 `skills` 是空的。
- 不应把五份完整 skill 全塞进 pack：太长、版本会漂移。pack 带一份 `tide-openspec-workflow` 最小闭环 + 各岗一份短 SOP 即可；完整 skill 留在仓里，作为深入阅读。
- 技能必须随包发布并物化到 `.claude/skills/<name>/SKILL.md`；`resources.skills` 按岗位收窄。
- 第三方技能包不要整包安装，按岗位挑 2–3 个文本技能；选型与 pin/license 见 `notes/open-source-skill-packs.md`。
- **资源缺口**：pack 的 `skills[].files` 已支持 `scripts/`/`references/`/`assets/`（最多 64 文件/2MB），但 `materializeAcpWorkspace` 只写 `SKILL.md`，不写 files；带脚本的 `webapp-testing` 放进 ACP 会丢 `scripts/with_server.py`。第一刀只进纯文本技能，5.9 修物化后再进脚本型技能。

## 三、逐岗矩阵（建议写进 manifest）

| 岗位 | 运行形态 | MCP（逐岗收窄） | 内置工具面 | 技能 |
|---|---|---|---|---|
| conductor 调度 | 1 个按波次启动；不常驻 | `fd-memory` 五件；`fleet` report_status/escalate/dispatch_post/decision_queue/decision_resolve；`fleet-architect` 只读三件；`board-read`; `input-request` | Read/Grep/Glob/Bash（只读 git/openspec）；无 Edit/Write；无浏览器 | `tide-openspec-workflow` + `tide-wave-dispatch` |
| proposer 提案 | 按需 1 个 | `fd-memory`；`fleet` report_status/escalate；`websearch`；`input-request` | Read/Grep/Glob/Bash；Write 只限 `openspec/changes/**`；不改源码；无浏览器 | `tide-openspec-workflow` + `tide-gap-proposal` |
| worker 实施 | N 个 ACP；短生命周期 | `fd-memory`；`fleet` report_status/escalate；`playwright` 交互子集；`websearch`；`input-request` | 完整代码面：Read/Write/Edit/Bash/Grep/Glob | `tide-openspec-workflow` + `tide-implementation` + `tide-ui-verification` |
| reviewer 审核 | 1 个，只读 | `fd-memory` 只读；`fleet` report_status/escalate；`playwright` 只读（navigate/snapshot/find/screenshot） | Read/Grep/Glob/Bash（git diff/CI）；无 Edit/Write；无 push | `tide-openspec-workflow` + `tide-review` |
| verifier 验证 | 1 个，只读 + 浏览器 | `fd-memory`（可写证据页）；`fleet` report_status/escalate；`playwright` 交互（默认禁 evaluate/run_code）；`input-request` | Read/Grep/Glob/Bash（CI/probe）；无 Edit/Write；无 push | `tide-openspec-workflow` + `tide-verification` |
| steward 主理人 | 1 个，合并门 | `fd-memory`；`fleet` report_status/escalate/decision_queue/decision_resolve；`board-read`；`input-request` | Read/Grep/Bash（git/CI/merge）；无 Edit/Write；无浏览器 | `tide-openspec-workflow` + `tide-merge` |

原则：
1. **只有 conductor 有派发权**；worker 只有 `task_claims` 领取权。对应 CrewAI 的 `allow_delegation=False` 默认。
2. **只有 proposer 写 change，只有 worker 写代码，只有 steward 合并**；三者工具面互斥。对应 Aider 的 architect/editor 分离。
3. **reviewer/verifier 只读**：代码面只读，浏览器 reviewer 只读、verifier 可交互；两者都不给 `git push`。
4. **浏览器只给三岗**：implementer 改 UI 要看页面，reviewer 要看证据，verifier 要真身份验收；conductor/proposer/steward 不给浏览器。
5. **`fleet-architect` 只给 conductor 的只读三件**；`fleet_apply` 谁都不给，避免执行岗改舰队编制。

## 四、需要补的平台能力（不是只改 manifest）

1. **逐岗内置工具面**：当前 pack 只有 `serving.toolFace=chat` 一个缩减档，不能表达「只读代码审核」。需要在 `compose-acp` 为每个角色写 `.claude/settings.json` 的 `permissions.deny`（`Edit`/`Write`/`NotebookEdit`/`Bash(git push *)`），或扩展 `services.toolFace` 枚举。光靠 persona 说「只读」不算数。
2. **bridge 行收窄**：`fleet`/`fleet-architect` 自动 bridge 目前绕过 `resources.mcpTools`。需要在 `#withFleetBridge` 之后按角色再裁一次，或把 bridge 行也纳入 `effectiveMcpTools`。
3. **browser lane 供给门**：`playwright` 声明了但部署没有 runtime/CDP 时会被整条省略；岗位需要 fail-loud 或 `request_input`，不能静默降级成「我看了下代码」。
4. **真身份**：`ego-browser` 不是 cell 里的可执行命令；必须落成 `BROWSER_CDP_ENDPOINT` 或人工登录流程，否则验证岗的「核心流程」判据是假的。
5. **技能正文随包**：`tide-openspec-workflow` + 六份短 SOP 要进 `skills[]`，否则还是「有口令无知识」。

## 五、对 `tide-v2-task-lease-acp-workers` 的增量

- `tide-coding-fleet` 新增 Requirement：逐岗工具面按证据职责最小授权；bridge 行必须收窄；浏览器缺失不得静默。
- tasks 增加 5.6–5.9：写矩阵进 manifest、逐岗内置工具面、bridge 收窄、browser lane 与真身份验收。
- `design.md` 增加 D10：工具面矩阵与开源依据；D11：浏览器策略（Playwright 优先，browser-use 只做探索）。
- 不在本轮实现 `browser-use` 集成；先把 `playwright` 用对。

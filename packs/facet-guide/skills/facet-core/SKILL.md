---
name: facet-core
description: 不打开 Facet 看板也能用核心：在任意 harness 里通过 facet core CLI 或 facet-core MCP 查状态、主理人值守/升级、work 卡与暂停/恢复/取消、msg 收发/确认/结案、goal 查看与暂停/恢复/事件/推进、narrative、attention 查看与批准/驳回/指派、记忆检索、packs、tide status、按岗位派发（role_dispatch）。当用户问 Facet 核心功能、主理人值守台、任务卡、消息、目标、叙事、审批或看板之外的读写时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.14.0"
---

# 不打开看板用 Facet Core（facet-core）

用户经常**不打开 Facet 看板**，而是在 Claude Code / Doubao / Codex 等 harness 里直接干活。Facet Core 把这些能力做成两套等价入口，读写的都是同一个核心（同一本账、同一个 PG/SQLite、同一套消息与目标）：

- **MCP 工具档**：harness 已接 `facet-core` 本地 stdio MCP，工具名 `facet_core_*`。**所有已知 ACP harness**（claude / acp / codex / doubao）由 `facet chat` / `facet work` 在 `session/new.mcpServers` 自动注入同一条 `facet-core` stdio 行（ACP 会话的单一来源）；`facet connect` / `facet core install` 写出的本地 MCP 配置服务于非 ACP 入口。`facet chat --mode` 把 MCP tool 当作 ability 按执行模式挂载：`auto`（有岗位包→solo，无包→coordinator）、`solo`（岗位能力+义务+完整 Core）、`coordinator`（主理人窗口：只挂 7 个控制面工具——`status` / `packs_list` / `pack_show` / `market_list` / `market_search` / `pack_install` / `role_dispatch`，选包装包在窗口内完成，具体任务用 `role_dispatch` 派给岗位）；外部 MCP 的 allowlist 由 `mcp-ability-gateway.mjs` 拦截 `tools/list` 与 `tools/call`，`facet-core` 自身按 `FACET_CORE_ALLOW_TOOLS` 收窄。
- **Bash CLI 档**：任意能跑命令的 harness 都能用 `facet core call <tool> --args '<json>'`（未挂到 MCP 工具时走这条，返回同一信封）。

两档返回同一个信封：`{schema:"facet-core-tool-result/1", ok, tool, data|error}`。

## 千面（FACET）实现流程的可验证性红线（强制）

**在 FACET/壹座仓库里实现任何可感知能力或修复缺陷时，可验证性先于实现**：写测试代码的同时就要产出可被 Tide verify 消费的证据，而不是先改实现再补断言。

1. **先判据后实现**：动手前列出可观察验收判据（Given/When/Then、可复跑命令或可展示界面）；判据不清先停下澄清，不凭“应该没问题”开工。
2. **测试必须绑定蓝图**：新增/修改测试时同步更新 `verification/verification.yaml` binding（`blueprint`/`story`/`scenario`/`tests`）；未被 binding 引用的测试不会进入 Tide 验证链路，不算交付。写入改动前跑 `node scripts/check-verifiability.mjs --base origin/main --head HEAD`。
3. **用户可见面必须有视觉证据**：改 `web/src/**`、`facet/web/src/**`、`packages/core/src/shared/components/**` 必须补/改 `visual: true` 的 Playwright 用例；CI 证据模式自动保存截图+录屏，缺一不通过。
4. **真实运行优先**：跨进程/服务/存储/协议边界的改动至少一条真实链路测试（真进程/真盘/真 IO/HTTP）；mock 单测只能补充，`evidenceMode: mock|mixed` 必须写 note，不得冒充 real。
5. **证据进入迭代才算完成**：CI 或 `scripts/tide-verification.mjs ingest` 生成 `verification/iterations/<id>/` 并同步到看板 `#/tide?view=evidence` 才算完成；只过本地单测、只推 main 或只在会话里说“已验证”都不算。临时豁免只能进 `verification/verifiability-waivers.json`（files/reason/owner/未来 expires），不得口头豁免。
6. **规范/范式变更先判层**：碰 `abilities/**/ability.json`、`docs/domain-patterns/**`、`product-blueprints/*.yaml` 时先跑 `node scripts/durability.mjs check`；`spec` 只能发新版本（蓝图/ability 抬 `version` 或新增 `id@version`，改 Ability 先 `durability.mjs ability-change` 判定），改完 `durability.mjs lock --write` 重锁再 `check`；`artifact` 只按 `durability.mjs plan`/`rebuild --write` 重建 stale，不全仓手改 `@generated-by`。细则见 `tide-flow` 技能的 durability 参考与 `docs/tide/durability-contract.md`。

细则见 `docs/tide/development-philosophy.md`「可验证性原则（强制）」、`docs/tide/verification-evidence.md` 与仓内 `AGENTS.md`「可验证性红线」。

## 第一站：先体检

```bash
facet doctor          # 只读：node / harness / provider / 两把键 / tide 台账 / 配置落点
```

然后做 Core 自检：

- MCP 档：直接调用 `facet_core_status`；
- Bash 档：`facet core status`（等价于 `facet core call facet_core_status --args '{}'`）。

读到 `ok:true` 且 `data.tools[]` 非空，说明 Core 已接好。`facet core status` 报未知子命令时，说明当前 CLI 还是旧版：走与你问题对应的原始命令族（`facet work` / `facet msg` / `facet goal` / `facet narrative` / `facet attention`，以及 `facet tide status --json`），并提示用户升级或重跑 `facet connect`。

**看板不是前置条件**：不要先让用户打开 web 控制台；能通过 Core 读写的就在这里完成。

## 工具清单（26 个）

| 场景 | 工具 | 读/写 |
|---|---|---|
| 自检 | `facet_core_status` | 读 |
| 主理人值守台 | `facet_core_steward_overview`（`recentLimit` 1-50） | 读 |
| 已装 pack | `facet_core_packs_list`、`facet_core_pack_show` | 读 |
| 能力发现（市场） | `facet_core_market_list`（`line`/`limit`）、`facet_core_market_search`（`q` 必填） | 读（联网） |
| 按需安装 pack | `facet_core_pack_install`（`packId` + `target`/`project`；一次一个包） | 写 |
| 岗位派发 | `facet_core_role_dispatch`（`role` + `task`；`pack` 缺省读 `FACET_CORE_CONTROL_PACK`，启动该岗位 solo 会话并返回结果） | 外部执行 |
| work 调度卡 | `facet_core_work_list`、`facet_core_work_show`、`facet_core_work_ledger`、`facet_core_work_update`（`action: pause/resume/cancel`） | 读/写 |
| Agent 消息 | `facet_core_msg_inbox`、`facet_core_msg_list`、`facet_core_msg_send`、`facet_core_msg_ack`、`facet_core_msg_resolve` | 读/写 |
| Goal Loop | `facet_core_goal_list`、`facet_core_goal_show`、`facet_core_goal_status`、`facet_core_goal_update`（`action: pause/resume/event/tick`；`event` 带 `eventType`） | 读/写 |
| Tide 进度 | `facet_core_tide_status`（可带 `--all` / `{"all":true}`） | 读 |
| 持续工作叙事 | `facet_core_narrative_list` | 读 |
| 待拍板/审批队列 | `facet_core_attention_list`、`facet_core_attention_decide`（`action: approve/reject/assign`，`actor` 必填，`assign` 带 `assignee`） | 读/写 |
| 协作记忆 | `facet_core_memory_search`（`query` 必填） | 读 |

### 缺能力时：查市场 → 装一个（不要预装全量）

装完 `facet-core` 不等于装了这个领域的能力。当用户要的事当前 packs 做不了，按这个顺序走，**不要一次性把市场搬下来**：

1. `facet_core_market_search`（或按线 `facet_core_market_list`）搜关键词，拿到候选的 `id` / `lineLabel` / `skillCount` / 是否官方。
2. 看依赖：清单里带 `mcpServers` 的包需要对应调用键/组（如 `legal`、`analysts`），没有键的包装上也用不了——先跟用户确认他有没有，别装一堆空壳。
3. 把「这个包能给什么、要什么前置、装到哪个 harness」讲清，等用户点头。
4. 再调 `facet_core_pack_install`（`confirm:true`）装**这一个**包，报告 `result.written` 与回执 `receipt.id`。

harness 边界：`pack_install` 的 `target` 只支持会写技能目录的 ACP harness（claude-code、cursor、codex、gemini-cli、qwen、opencode、qoder、pi、openclaw、hermes、trae、zcode、workbuddy）。**豆包（doubao）不在其中**——豆包侧只能把 `facet-core` 作为自定义连接器（STDIO `npx -y @finddatatechnology/facet@x.y.z core mcp`）用工具面，落不了 pack 的 `SKILL.md`；在豆包里遇到「需要某个 pack 的能力」，如实说明这条边界，给替代路径（换一个支持的 harness，或让用户在本机装 CLI 后继续），不要假装装上了。

先跑 `facet core tools` 看机器可读 schema（每个工具的 inputSchema、annotations）。写操作 = `msg_send` / `msg_ack` / `msg_resolve`，以及四个带确认的 Core 写工具 `attention_decide` / `goal_update` / `work_update` / `pack_install`；`work run-now` 这类长任务没放进 Core（会阻塞 MCP），需要时用独立终端 `facet work run-now <id>`。

### Core 写工具的确认 / 幂等 / 审计回执

- **必须显式确认**：`attention_decide` / `goal_update` / `work_update` / `pack_install` 调用时必须带 `confirm:true`。先在对话里向用户说明目标 id 与动作并得到确认，再传 `confirm:true`；缺确认返回 `error.code="CONFIRMATION_REQUIRED"`，不会改任何状态。可先传 `dryRun:true` 拿 `argvPreview` 预览（不写、不记回执）。
- **幂等**：可带 `idempotencyKey`（≤200 字符）。同 key + 同参数重试返回上次缓存结果，`receipt.idempotent:true` 且不重复改状态；同 key 换参数返回 `IDEMPOTENCY_KEY_CONFLICT`。不带 key 时自动按「工具+动作+目标+参数」做 10 分钟重试去重，之后仍可再次执行同一动作。
- **审计回执**：成功响应 `data = {schema:"facet-core-write-result/1", action, targetId, result:<CLI 原始结果>, receipt:{id, at, tool, action, targetId, argsDigest, confirmed:true, ok:true}}`；本地审计追加到 `~/.facet/core/audit.jsonl`（0600），幂等索引在 `~/.facet/core/receipts.json`（0600，7 天滚动）。失败也会写审计并在 `error.details.receipt` 返回回执。
- `msg_send` / `msg_ack` / `msg_resolve` 保持既有轻量写路径（不要求 `confirm` 字段，但同样只在用户明确要求时调用）。

## Bash 档怎么调

先确认命令可用：`command -v facet`。某些 harness（例如豆包 Bash 沙箱）的 PATH 不含 `/opt/homebrew/bin` 或 `~/.facet/bin`；此时优先用 `/opt/homebrew/bin/facet` 或 `~/.facet/bin/facet-runtime`，也可把其所在目录临时加到 `PATH`。只要其中一个能执行 `core status`，就在当前 harness 继续，不要因为裸 `facet` 未命中 PATH 就退回「打开看板」。

```bash
facet core status
facet core tools
facet core call facet_core_steward_overview --args '{"recentLimit":5}'
facet core call facet_core_work_list --args '{}'
facet core call facet_core_work_show --args '{"id":"steward-tide-watch"}'
facet core call facet_core_msg_list --args '{"state":"open","limit":20}'
facet core call facet_core_msg_send --args '{"from":"agent:my-agent","to":"role:tide-steward","form":"request","title":"请确认 X","body":"证据：…","priority":"normal"}'
facet core call facet_core_msg_ack --args '{"id":"amsg_xxx","by":"agent:my-agent"}'
facet core call facet_core_msg_resolve --args '{"id":"amsg_xxx","by":"agent:my-agent","note":"已处理"}'
facet core call facet_core_goal_list --args '{}'
facet core call facet_core_narrative_list --args '{"limit":10}'
facet core call facet_core_attention_list --args '{"status":"pending","limit":20}'
facet core call facet_core_attention_decide --args '{"id":"attn_xxx","action":"approve","actor":"owner@local","reason":"已核对","dryRun":true}'
facet core call facet_core_attention_decide --args '{"id":"attn_xxx","action":"approve","actor":"owner@local","reason":"已核对","confirm":true,"idempotencyKey":"approve-attn_xxx-1"}'
facet core call facet_core_goal_update --args '{"goalId":"goal_xxx","action":"pause","note":"等待评审","confirm":true}'
facet core call facet_core_work_update --args '{"id":"steward-tide-watch","action":"pause","confirm":true}'
facet core call facet_core_memory_search --args '{"query":"部署约定","limit":5}'
facet core call facet_core_tide_status --args '{"all":false}'
```

- 长 JSON / 含引号内容用 `--args-file <path>`，不要把参数拼进 shell 字符串；`--args` 必须是 JSON 对象。
- 工具失败时信封是 `ok:false` + `error.code/message`，按它排障，不要把失败说成成功。
- 环境变量接线（工作台账/消息 PG）不再内嵌在 MCP 配置或 `session/new` 行里：`facet core install` / `facet chat` / `facet work` 会把 allowlist 内的 `FACET_*` / `PLATFORM_*` / `TIDE_*` 快照写入 0600 的 `~/.facet/core-env.json`，MCP 行/配置只带 `FACET_CORE_ENV_FILE=<该文件路径>`；`facet core mcp` 启动时先加载它再合并缺省变量（已有显式 env 优先）。Bash 档如果没经过 `facet chat/work`，仍可在命令前显式带 `FACET_WORK_STORE_URL` 等变量；`facet core install` 的 JSON 响应只给 `envFile` 路径和 `envKeys` 名字，不展开值。

## 接入当前 harness

```bash
facet connect --target <harness>                 # 铸键 + 装指南 + 自动写 facet-core（支持的目标）
facet install <packRef> --target <harness>       # 装 pack 时也会自动写 facet-core MCP
facet core install --target claude-code --project <dir>   # 只补 facet-core MCP（项目级）
facet skills sync                                # CLI 升级后刷新已落地的第一方指南技能副本（含 ~/.agents/skills）
```

- 支持本地 MCP 配置写入的 target：`claude-code`、`cursor`、`gemini-cli`、`qwen`、`codex`。
- 写进 harness 的 `facet-core` 条目只有 `command=<绝对 node>`、`args=[<facet CLI>, "core", "mcp"]`、`env: {FACET_CORE_ENV_FILE: "<0600 快照路径>"}`；**不含任何 PG 连接串/密码/令牌**。`facet core install` 写 Claude 本地 MCP 配置时条目带 `type:"stdio"`；ACP `session/new` 里的 stdio 行按 ACP v1 规范不带 `type`（带 `type:"stdio"` 会被 claude-agent-acp 静默忽略，`facet chat` 已在输出边界自动归一）。`facet core install` 输出 `{schema:"facet-core-install/1", ok, target, file, scope, entryName:"facet-core", transport:"stdio", envFile, envKeys[], mcpEnvKeys:["FACET_CORE_ENV_FILE"]}`，`envKeys` 只是快照里的变量名。
- Claude Code 项目级条目落在 `<project>/.mcp.json`；用户级落 `~/.claude.json`。写完后需要新开/重启该 harness 会话才会加载 MCP。
- **ACP 所有已知 harness**（claude / acp / codex / doubao）由 `facet chat` / `facet work` 在 `session/new.mcpServers` 自动注入 `facet-core` stdio 行（单一来源，不需要先跑 `facet core install`；同名 session/new 行覆盖 harness 配置里的旧同名条目，避免重复）。Claude Code 2.1.33x 默认把 MCP 工具收进 deferred 工具搜索（`ToolSearch` / `DeferredToolPlaceholder`，省首轮上下文但工具已 connected）：先用 `ToolSearch` 搜索 `facet_core_status` 或 `facet-core` 选中，再直接调用对应 `mcp__facet-core__facet_core_*` 工具。如果当前会话里确实没有 facet-core（例如不在 facet 会话中、CDP 桥不承载 mcpServers、或 MCP 启动失败），直接用 Bash 档 `facet core call ...`；pack 技能与岗位 prompt 也按 CLI 降级工作。个别排障可用 `FACET_CORE_MCP=0` 关闭自动 Core 行。
- `facet core mcp` 启动的是本地 stdio MCP 服务（不连看板、不依赖 broker、不需要 wgk 调用键）；启动时若设置 `FACET_CORE_ENV_FILE`，先加载该 0600 快照（仅 allowlist 变量，不覆盖已有显式 env）。看板只是同一核心的投影。
- **技能副本同步**：升级 CLI 后，已装到 `~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills` 等目录的 `facet-core` / `facet-connect` / `tide-onboard` 不会自动变；跑 `facet skills sync`（可加 `--target <harness>` / `--json`）从当前 CLI 自带指南重写并更新 applied 台账。

## 典型问题怎么答

- **「去看看主理人值守台 / 升级」**：优先 `facet_core_steward_overview`；若 `data.escalations.live.ok === false`，明确说「消息库未接通（PG 环境未加载）」，不要谎报 0 条升级；给出需补的 env 或让用户检查 MCP 的 `envKeys`。
- **「Tide 现在跑到哪了」**：`facet_core_tide_status` 的 JSON 可能很大（数十万字节），只摘要 `waves` 数、活跃波次、`queueHealth` 和失败项，不要整段倾倒。
- **Tide 多开发模式**：模式选择/校验/实验/阶段覆盖/对象文档校验走 CLI `facet mode` / `facet sprint` 与 `/sprint` 看板（由 `tide-guide` 的 `tide-sprint` 维护），不在 `facet-core` 工具清单内；需要时先读 `tide-sprint` 或 `docs/tide/development-philosophy.md`/`docs/tide/development-modes-tutorial.md`。
- **「另一台机器/另一个人的 AI 也要看这个看板或访问这个本机服务」**：不在 Core 工具清单内，也不是复制数据库或手工 `tailscale serve`——走 `facet expose`（见 `facet-expose` 技能）：`facet expose status` 看现状、`facet expose service add …` 登记本机端口、`facet expose grant add …` 给别的机器/人签一次性访问链接。
- **「给某个角色/agent 发消息」**：`msg_send` 后必须用 `msg_list`/`msg_inbox` 读回确认，再报告消息 id 和状态。
- **「work 卡状态 / 暂停恢复取消」**：`work_list` 返回里看 `backend`（`postgres` 才是共享台账，`sqlite` 是本地默认）；`work_show` 看 `paused`、`nextRun/nextAt`、`lastRunState`、`runs`。改状态用 `work_update`（先确认目标与动作，再 `confirm:true`；`cancel` 不可逆）。
- **「批准/驳回/改派待办」**：先 `attention_list` 确认 id，再用 `attention_decide`（`actor` 必填；`assign` 要 `assignee`），返回 `receipt.id` 与 `result.item.status`。
- **「暂停/恢复目标 / 记录 CI 或本地反馈」**：用 `goal_update`（`pause`/`resume`/`event`/`tick`；`event` 必带 `eventType`）。
- **写入类工具**（`msg_send` / `msg_ack` / `msg_resolve` 以及 `attention_decide` / `goal_update` / `work_update`）是共享状态变更：只在用户明确要做时调用；新写工具必须带 `confirm:true`，并报告返回的 id/状态/回执 id（`receipt.id`）。

## Input

- **参数缺省**：未提供工具名或参数时，先跑 `facet core status` 看可用工具与存储接线；`--args` 省略按 `{}`，长 JSON 或含引号内容用 `--args-file <path>`；`recentLimit` 未提供时用工具默认值，用户明确要多少才带。
- **歧义**：用户只说「看看核心/看看情况」没点名工具，或同时有多个候选（多张 work 卡、多个会话/目标）时，先用只读列表缩小范围并询问用户澄清，不猜；读不到 MCP 工具列表时先确认 harness 能否跑 Bash，再选 MCP 或 CLI 档。

## Handle states

- **If `facet core status` 返回 `ok:false` 或报未知子命令**：当前 CLI/接线不可用，退回对应原始命令族（`facet work` / `facet msg` / `facet goal` / `facet narrative`）并提示升级或重跑 `facet connect`；不要要求用户打开看板。
- **If 没有 `facet_core_*` MCP 工具**：Claude Code 先试 `ToolSearch` 搜索 `facet-core` 选中 deferred 工具；确认当前会话没有挂载后再走 Bash 档 `facet core call <tool> --args '<json>'`，返回值仍按同一信封解析。
- **If 写入工具返回 `CONFIRMATION_REQUIRED`**：这是防误写门——先向用户说明目标 id/动作，确认后再带 `confirm:true` 重试；不要绕过确认直接调用原始 CLI。
- **If 写入工具返回 `IDEMPOTENCY_KEY_CONFLICT`**：该 `idempotencyKey` 已被不同参数使用；换一个新 key（或去掉 key），不要复用旧 key 重放不同动作。
- **If 写入工具返回 `ok:false`**：按 `error.code` / `error.message` / `error.details.receipt` 排障，并调用对应只读工具（`msg_list` / `attention_list` / `goal_status` / `work_show`）核对共享状态，不把失败报成成功。

## Entry types

- **模糊进入**：用户只说「在 harness 里看看 Facet / 主理人在干嘛」没点名工具——先跑 `facet core status`，再挑最贴近的只读工具（`facet_core_steward_overview` / `facet_core_tide_status` / `facet_core_work_list`）给摘要。
- **明确点名**：用户点名 `facet_core_*` 工具或 `facet core call ...`——直接按对应工具调用，并按 Output 报告关键字段。

## Output

- 报告用信封里的 `ok` 与现实字段：自检给「MCP/CLI 档位 + 存储接线 + tool 数」；值守给「最新轮时间/状态、最近报告数、open 升级数与标题、30 分钟卡状态」；列表只摘关键行与数量。
- 失败时报 `error.code` / `error.message` 与下一步命令（`facet core status`、`facet core install --target …`、`facet doctor`），不伪造成功。

## Guardrails

- 不要求用户打开看板才能用核心；不把「看板能看」当「harness 能用」。
- 不把键明文、PG 密码、令牌写进回复或日志；`facet core install` 的响应只报 `envFile` 路径与 `envKeys` 名字，不展开值，也不读取/打印 `core-env.json` 的内容。改 Core 写状态前必须得到用户确认并带 `confirm:true`；不滥用 `confirm:true`。
- 不绕过 tool 白名单直接拼 shell 参数注入；不要把 `ok:false` 的工具结果包装成成功。
- 不调用未暴露的长任务入口（`work run-now`、`tide dispatch` 等）；这些留给有明确终端上下文的操作。

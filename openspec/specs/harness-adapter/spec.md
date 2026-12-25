# harness-adapter Specification

## Purpose

Defines the agent-level harness adapter contract: how the agent-runner drives any AI harness
(dsh today, ACP-speaking agents like Claude Code next) through one interface — spawn, turns,
usage, lifecycle, and capability self-report — so serving a deployed agent is independent of the
harness process behind it.

## Requirements

### Requirement: The harness adapter contract is agent-level and harness-neutral

The runner SHALL drive every hosted agent through a harness adapter implementing one contract:
spawn a harness runtime for one composed agent home, run a turn for a session id (returning the
assistant text and any usage the harness reports), cancel/stop the runtime, expose the runtime
pid for footprint sampling, and report its capabilities. The contract SHALL be agent-level only:
density tricks (multi-agent co-hosting), wire session namespacing, persona/model parking, and
live-control RPCs are harness-implementation details and SHALL NOT appear in the interface.
Two adapters SHALL be interchangeable behind the interface — a test suite drives the same
contract assertions against every adapter implementation.

#### Scenario: Adapters are interchangeable behind the contract

- **WHEN** the contract test suite runs against the dsh adapter and an ACP adapter
- **THEN** both satisfy the same spawn/turn/stop/pid/capabilities assertions without
  harness-specific branches in the test body

#### Scenario: Harness-specific depth stays inside the implementation

- **WHEN** the ACP adapter is inspected
- **THEN** it exposes no pod-density, wire-namespacing, or preset-parking surface — those
  concepts exist only in the dsh adapter's internals

### Requirement: Capabilities are self-reported and absence degrades open

An adapter SHALL report its capabilities (at minimum: whether live model switching, session
cancel, streaming deltas, and per-session persona selection are available). Callers SHALL
degrade open on absent capabilities: a missing capability field means unknown, not unsupported —
the runner keeps its legacy paths, and a control call against an unsupported capability SHALL
fail with a structured error naming the missing capability rather than silently no-op or crash.

#### Scenario: A control call on an unsupported capability fails structurally

- **WHEN** the host asks an ACP-adapter agent for a live persona switch it does not support
- **THEN** the call fails with a structured error naming the unsupported capability, and the
  agent's current composition is untouched

#### Scenario: Absent capability metadata degrades open

- **WHEN** an adapter reports no capabilities at all (older implementation)
- **THEN** the runner proceeds with its legacy paths and never refuses the agent for
  missing capability metadata

### Requirement: The ACP adapter drives any ACP-speaking agent binary over stdio

The ACP adapter SHALL drive an external harness process over stdio using the Agent Client
Protocol: `initialize` handshake, lazy `session/new` per conversation context (absolute cwd),
optional `session/set_config_option` for model selection, `session/prompt` per turn settling on
the reported stop reason, `session/cancel` for cancellation, and usage parsed from the wire's
`usage_update` notifications when present. A harness whose declared binary cannot start, whose
handshake fails, or whose turn ends without assistant text SHALL surface the same structured
error families the dsh path uses (cold-start failure, failed turn, empty turn) so metering and
billing semantics stay uniform across harnesses. Sessions SHALL persist across adapter restarts
by the same session id when the ACP agent supports session resume; where it does not, a
restarted adapter SHALL start the conversation fresh and SHALL NOT mix histories.

#### Scenario: An ACP turn returns assistant text and usage

- **WHEN** a deployed ACP-harness agent serves one A2A turn
- **THEN** the turn settles with the assistant's text, and usage is recorded when the wire
  carried `usage_update`

#### Scenario: An empty ACP turn settles as a failed turn

- **WHEN** an ACP harness's turn ends without any assistant text
- **THEN** the turn fails with the same empty-turn error family the dsh path uses, and the
  meter records it as a failed turn

#### Scenario: Restart continuity follows the ACP agent's own resume support

- **WHEN** the ACP adapter restarts and a known session id receives another message
- **THEN** the conversation resumes when the ACP agent supports it; otherwise it starts fresh
  on that context without mixing histories and without error

### Requirement: Harness selection is declared per deployment and gated at deploy time

A deployment descriptor MAY declare its harness (`harness` field; absent = the runner's default
harness). A pack's serving contract SHALL be able to declare that harness as a bounded NAME
(the runner-side allowlist resolves a name, never a command), and the manifest validator SHALL
admit that declaration — a gate that reads a field the publish path refuses is a broken seam.
The declared name SHALL resolve to a canonical id in the harness catalog (openspec: harness-catalog),
and only ids carrying an `execute` facet SHALL be admissible as a serving harness. The runner SHALL
report the harnesses it can host in its heartbeat, and the deploy gate SHALL refuse — naming the
missing harness and the target runner — a deployment whose declared harness is not in the target
runner's reported set; unknown or absent self-report SHALL degrade open, exactly like the
model-roster gate. The heartbeat SHALL also carry the runner's pod co-hosting mode (density) so
fleet views can tell solo runners from pod runners; an absent density field SHALL degrade open
(read as a solo runner). Routing a deployment to a runner SHALL use the existing runner assignment
channel; no second placement mechanism SHALL be introduced.

#### Scenario: A harness-mismatched deployment is refused at deploy time

- **WHEN** a descriptor declares `harness: acp-claude-code` and the target runner reports only dsh
- **THEN** the deploy is refused with an error naming the harness and the runner

#### Scenario: A declared harness publishes and reaches the deploy gate

- **WHEN** a pack's serving contract declares `harness: acp-claude-code` and the pack is published
- **THEN** the manifest validates (the declaration resolves to a catalog id with an execute facet) and a deploy of the
  published version to a runner reporting only dsh is refused with the mismatch error

#### Scenario: A GUI-only editor id is not admissible as a serving harness

- **WHEN** a pack declares an install-only catalog id (no execute facet) as its serving harness
- **THEN** the manifest validator or the deploy gate refuses it, naming the missing execute capability

#### Scenario: The heartbeat reports hostable harnesses

- **WHEN** a runner with both dsh and ACP adapters heartbeats
- **THEN** its runner_stats row carries the harness set the deploy gate reads

#### Scenario: The heartbeat reports the runner's density mode

- **WHEN** a runner configured for pod co-hosting heartbeats
- **THEN** its runner_stats row carries a truthy pod density field, and a solo runner carries a
  falsy one

#### Scenario: Unknown harness metadata degrades open

- **WHEN** the target runner's heartbeat carries no harness field (older runner)
- **THEN** the deploy proceeds under the legacy behavior

### Requirement: Pack content materializes into the target harness's native layout

The runner's composition SHALL be harness-aware: a deployment's pack content — persona, skills,
MCP references, and data-workspace declaration — SHALL be materialized into the layout the
declared harness natively reads. For the default dsh harness this SHALL be the existing
private-home pipeline, unchanged; for an ACP harness this SHALL be a private per-agent
workspace carrying the persona as the harness's native project-instructions file, one
harness-native skill entry per pack skill, the MCP references on the harness's
session-creation channel as authorized streamable-http servers, and the data workspace
exposed through the process environment. Composition SHALL NOT materialize artifacts the
target harness cannot read (no dsh home for a non-dsh spawn). Pack parts with no honest
equivalent on the target harness SHALL fail closed with a structured error naming them
(deployment secrets) or degrade with a recorded warning (tool allowlists) — never silently
drop. Deployer billing SHALL be preserved across harnesses: a deployment pinning a billing
key reference authenticates its harness process with the deployer's key, uniform with the
dsh path's attribution semantics. A hosted harness name without a layout mapping SHALL serve
bare — workspace, environment, model — with the unmapped content parts named in a warning.

When a deployment's pack declares the pure-declaration modules — instructions, commands, rules,
subagents — composition SHALL materialize each into the location the declared harness's catalog
record names for that module kind, and SHALL carry them under the same fail-closed/degrade
discipline: a module the target harness declares no location for degrades with a recorded warning
naming the module, never a silent drop and never a guessed path. A pack that declares none of
these modules composes byte-identically to before this capability.

#### Scenario: An ACP deployment's pack content lands in the harness-native workspace

- **WHEN** an ACP-harness deployment with a persona, two skills, one MCP reference, and a
  data-workspace declaration is composed
- **THEN** its private workspace carries the persona as the harness's project-instructions
  file, one harness-native skill entry per skill, the MCP reference rides the
  session-creation channel as a streamable-http server bearing the caller's authorization,
  and the data workspace reaches the process as environment markers

#### Scenario: Declared modules materialize where the catalog names

- **WHEN** an ACP-harness deployment declares a command and a rule, and the harness's catalog
  record names a commands location and a rules location
- **THEN** the command and rule are written to those locations in the harness's native form

#### Scenario: A module without a location degrades with a named warning

- **WHEN** a deployment declares a subagent but the harness's catalog record names no subagents
  location
- **THEN** composition still serves, and a recorded warning names the subagent module as having
  no location on that harness

#### Scenario: The dsh composition pipeline is unchanged

- **WHEN** a deployment on the default dsh harness is composed and spawned
- **THEN** it materializes exactly the private dsh home the runner produced before
  harness-aware composition — no harness-native workspace files appear in a dsh home, and
  no dsh home is built for a non-dsh spawn

#### Scenario: Deployment secrets are refused, not silently dropped

- **WHEN** an ACP-harness deployment declares deployment secrets and composition runs
- **THEN** composition fails with a structured error naming the secrets and the harness's
  lack of a controlled channel for them — the agent never starts half-credentialed, and the
  failure distinguishes itself from a fetch failure

#### Scenario: An unmapped harness serves bare with the gap named

- **WHEN** a hosted harness name has no layout mapping and its deployment declares pack
  content beyond the bare spawn inputs
- **THEN** the deployment still serves with its workspace, environment, and model, and a
  recorded warning names every content part that found no native mapping

#### Scenario: The deployer's billing key applies on the non-default harness

- **WHEN** an ACP-harness deployment pins a billing key reference while its runner holds a
  standing harness credential
- **THEN** the spawned harness process authenticates with the deployer's key, so its turns
  bill the deployer with the same attribution semantics as the dsh path

### Requirement: Every outgoing HTTP call from platform processes carries a timeout

Gateway and server processes SHALL issue no outbound HTTP call without a bounded timeout: a shared fetch wrapper with a default timeout (overridable per call site) SHALL cover the login path (WeChat code2Session exchange) and the MCP bridge family, and all remaining bare `fetch` call sites. Timeout errors SHALL surface as structured failures distinguishable as retryable, not as hangs.

#### Scenario: Login exchange cannot hang the browser session

- **WHEN** the WeChat code2Session endpoint is unreachable and a user logs in
- **THEN** the exchange fails with a timeout error within the configured bound and the login surface shows a retryable failure

#### Scenario: Loopback self-call timeout self-heals

- **WHEN** an MCP bridge call to a loopback service stalls beyond the timeout
- **THEN** the call fails with a structured timeout error and the calling lane records a retryable failure instead of hanging

### Requirement: Core execution modules carry contract tests

The four untested core execution modules SHALL each carry a minimum contract test: `server/cron-runner.js` (state transitions and catch-up decisions via extracted pure functions), `gateway/index.js` (assembly smoke asserting the OpenAPI paths shape), `gateway/cell-report.js` (report payload shape), and `agent-runner/harness/acp.js` (adapter contract parity with the dsh adapter's test seam). These tests SHALL run in the standard unit lane.

#### Scenario: Cron-runner decisions are testable pure functions

- **WHEN** the catch-up/retry decision logic is extracted from cron-runner into pure functions
- **THEN** a unit test covers fire/skip/backoff decisions across the tolerance window boundary cases

#### Scenario: Gateway assembly smoke

- **WHEN** the gateway app assembles in test mode
- **THEN** an assertion on the OpenAPI paths shape passes (assembly regression guard)

### Requirement: Harness credentials never persist in a harness config directory

An ACP harness's credentials SHALL reach the child process only through the spawn environment the runner injects
(`AGENT_RUNNER_ACP_ENV`, plus a deployment's own credential override) — the channel the harness actually reads, per
add-harness-adapter D9. Whenever the spawn names a harness config directory (`CLAUDE_CONFIG_DIR`) that directory SHALL NOT
retain credential values: at every spawn the runner SHALL inspect its `settings.json` and, when it carries a credential
value — `env.ANTHROPIC_AUTH_TOKEN`, `env.ANTHROPIC_API_KEY`, or a top-level `apiKey` / `primaryApiKey` — SHALL rewrite the
file without those keys at mode 0600, logging the dropped key names and never their values. The guard SHALL act only on a
directory the spawn names explicitly, and MUST NOT fall back to the CLI's default `$HOME/.claude`, because that is also where
an operator's own harness configuration lives in exactly that shape. A file that cannot be parsed, read, or rewritten SHALL
be left as found and reported by path; the runner MUST NOT treat an unsanitized file as sanitized, and MUST NOT fail or
refuse the spawn because of this guard — a dirty config file is a disclosure to log, not a reason to take the agent down.
Removing credentials SHALL NOT by itself create a settings file: the only reason the runner writes a file it did not find is
the model declaration required by "The runner declares the harness model in the config directory it names".

#### Scenario: A settings file carrying the live token is stripped at spawn

- **WHEN** the runner spawns an ACP child whose named config directory's `settings.json` carries `env.ANTHROPIC_AUTH_TOKEN`
- **THEN** the file is rewritten without that key at mode 0600, the log line names the dropped key only (never the value),
  and the child still authenticates from the injected environment

#### Scenario: A clean config directory is left untouched

- **WHEN** the named config directory has no `settings.json`, or one whose settings carry no credential value
- **THEN** no credential key is written, and a file that was already clean is not rewritten for the credential pass's sake —
  a file may still be created or corrected by the model declaration in "The runner declares the harness model in the
  config directory it names", which is the only reason the runner writes a file it did not find

#### Scenario: Only the directory the spawn names is guarded

- **WHEN** the spawn sets no `CLAUDE_CONFIG_DIR`, and a `$HOME/.claude/settings.json` carries a credential value
- **THEN** that file is neither rewritten nor re-moded, and nothing is logged — the runner does not reach into a home
  directory it was not pointed at

#### Scenario: An unparseable file degrades open and is named

- **WHEN** the named config directory's `settings.json` is not valid JSON, or cannot be read or rewritten
- **THEN** the file is left as found, the runner reports it by path, and the spawn still proceeds

### Requirement: The runner declares the harness model in the config directory it names

When the spawn names a harness config directory (`CLAUDE_CONFIG_DIR`) and the injected spawn environment declares
`ANTHROPIC_MODEL`, the runner SHALL ensure that directory's `settings.json` declares that model in its top-level `model`
field — creating the file at mode 0600 when it is absent, and updating only that field when it differs. When the injected
environment also declares `ANTHROPIC_BASE_URL`, the runner SHALL mirror it into the file's `env.ANTHROPIC_BASE_URL`, because
the file's own copy is what the harness resolves first. Every other setting in the file SHALL be preserved as found, no
credential key may be introduced by this write, and the declaration SHALL be idempotent: a file that already declares the
injected model and base URL is left byte-identical. When the injected environment declares no `ANTHROPIC_MODEL`, the runner
SHALL invent none and leave an absent file absent. As with the credential pass, the runner MUST NOT fall back to
`$HOME/.claude`, MUST NOT fail or refuse the spawn because of this declaration, and SHALL report a file it could not write by
path without echoing its contents.

#### Scenario: A runner with no settings file gets the declared model

- **WHEN** the named config directory has no `settings.json` and the injected env declares `ANTHROPIC_MODEL`
- **THEN** the runner creates it at mode 0600 declaring that model, and the injected `ANTHROPIC_BASE_URL` when declared

#### Scenario: A settings file declaring another model is corrected, not replaced

- **WHEN** the file declares a different model from the injected `ANTHROPIC_MODEL` and carries other settings
- **THEN** only `model` and `env.ANTHROPIC_BASE_URL` (when the env declares one) change, every other setting survives, and
  the log names the correction without dumping the file

#### Scenario: An already-correct declaration is left byte-identical

- **WHEN** the file already declares the injected model and base URL
- **THEN** nothing is written

#### Scenario: No declared model means no invention

- **WHEN** the named config directory has no `settings.json` and the injected env declares no `ANTHROPIC_MODEL`
- **THEN** no file is created and the spawn proceeds unchanged

### Requirement: ACP adapter members get the same fleet tool rows as dsh

ACP 路径的子进程 SHALL 获得与 dsh 路径完全相同的舰队桥 MCP 行（`fleet`、`fleet-architect`），行内容来自同一个端点来源（`fleetBridgeEndpoint`），仅 wire 形状不同（dsh 为 loader row、ACP 为 http 行）。该对等 SHALL 在三条路（单人 dsh / pod dsh / ACP）的 MCP 行上以**同一组服务名与同一 header 集合**体现——同输入得同 URL 与 header 集合是该对等的结构判据。

#### Scenario: ACP 子进程的工具面含 fleet 与 fleet-architect

- **WHEN** 以一个非 public-facing 的部署描述符经 ACP 路径 spawn（无 origin 未就绪的情况）
- **THEN** 其 MCP 行含 `fleet` 与 `fleet-architect` 两行
- **AND** 两者的 URL 与 header 集合（`x-fleet-bridge-base`、`x-fleet-bridge-token`、`x-fleet-host-token`、`x-fleet-bridge-owner`）与 dsh 路径同一来源

#### Scenario: public-facing 部署不挂舰队桥

- **WHEN** 部署描述符标记 `public_facing === true`
- **THEN** ACP 路径的 MCP 行不含 `fleet` 与 `fleet-architect`
- **AND** 该门控与 dsh 路径使用同一判据（`descriptor.public_facing !== true`）

#### Scenario: owner 解析复用同一函数

- **WHEN** spawn 一个 ACP 成员
- **THEN** 桥行使用的 owner 与 input-request 挂载的 owner 来自同一个解析（`inputRequestOwnerOf(descriptor, config)`）
- **AND** owner 为空（部署者邮箱未知）时不追加需要 owner 的桥行，与 input-request 的既有处理一致

#### Scenario: origin 未就绪时不挂行

- **WHEN** `fleetBridge.origin` 缺失（桥尚未证明自己在 boot 时存活）
- **THEN** ACP 路径的桥行返回空数组，MUST NOT 挂载指向不可达地址的行

### Requirement: 宿主托管集合同时门控 serving spawn 与岗位轮

runner 判定「本宿主托管哪些执行 harness」的集合 SHALL 只有一个来源，并 SHALL 同时被两条执行路径预检：serving 部署的 spawn 预检，以及 cell 岗位轮（`server/cron-runner.js` 的 `runPersonaTurn`）在开轮前的预检。任一处的存在 MUST NOT 掩盖另一处的缺口；两处用的托管集合 MUST NOT 各写一份。

岗位轮的预检 MUST 发生在任何模型/凭据切换之前，声明不被托管时 SHALL 以结构化失败（`harness_not_hosted_here`，结算为 `failed`、失败类别 `harness_unsupported`）返回，MUST NOT 用宿主默认执行器代为跑一轮再记成功。

#### Scenario: serving 已挡而岗位轮未挡视为未修复

- **WHEN** serving 部署的 spawn 预检已拒绝一个不被托管的 harness，而 cell 岗位轮仍静默用 dsh 执行该声明
- **THEN** 该缺口被视为未修复

#### Scenario: 岗位轮预检不消耗模型与凭据

- **WHEN** 某岗位声明一个本宿主不托管的 harness
- **THEN** 该轮在 `resolveTurnKeyBinding` / `switchModelTo` / `applyTaskKey` / `dshBridge.prompt` 之前被拒绝

### Requirement: catalog 能力档位必须被求值或被登记为 advisory

harness catalog 的 `execute.capabilities` 中每个键 SHALL 要么有一个真实消费者（`CAPABILITY_CONSUMERS`），要么被显式登记为仅供 runner 侧参考（`ADVISORY_CAPABILITIES`）。新增一个未登记的键 SHALL 使不变量测试变红，MUST NOT 让一个恒无读者的能力字段在读面上看起来在生效。

#### Scenario: 未登记的键被测试拒绝

- **WHEN** 向某条 harness 记录的 `execute.capabilities` 新增一个既非消费者也未登记 advisory 的键
- **THEN** `lib/harness-catalog.test.js` 的不变量测试失败并点名该键

### Requirement: 未知的 update/stream-json 子类型静默跳过，不逐行打印、不升级为回合失败

ACP 适配器（`agent-runner/harness/acp.js`）对 `session/update` 中未知的 `sessionUpdate` 子类型 SHALL 静默跳过：MUST NOT 逐行打印、MUST NOT 抛错、MUST NOT 因此把回合记为失败；已知子类型（`agent_message_chunk` / `usage_update` / `tool_call` / `tool_call_update` 等）的处理 MUST 保持不变。适配器托管子进程的 stderr 时，agent 自身对未知 stream-json 子类型（如 `type:"system", subtype:"thinking_tokens"`）的 `Unexpected case` 告警 SHALL 按子类型计数并至多首次告警一次，MUST NOT 逐行放大；其余 stderr 行 SHALL 照旧转发，不得静默真实错误。

#### Scenario: thinking_tokens 不产生逐行噪声

- **WHEN** agent 在流中发出 `thinking_tokens` 子类型并在 stderr 打印对应 `Unexpected case` 行
- **THEN** 该轮文本、`stopReason`、usage 与工具事件照常产出，日志中不出现逐行的 `Unexpected case`，未知子类型只被计数

#### Scenario: 已知事件处理不变

- **WHEN** 同一轮同时携带 `agent_message_chunk`、`usage_update` 与 `tool_call` 更新
- **THEN** 文本、上下文窗口、工具事件与注入未知子类型前完全一致

### Requirement: 回合暴露存活脉冲与协作式取消/重置控制面

适配器 SHALL 让一次回合暴露非文本的**存活脉冲**：模型思考、工具调用开始/更新、计划更新、context-window 更新都必须能以 `onPulse(source)`（或与文本 `onDelta` 等价的独立通道）通知调用方，且 MUST NOT 把脉冲混入助手文本。适配器 SHALL 提供**协作式取消**（`cancelTurn(sessionId)`：发出取消、不杀进程，由原回合以 `cancelled` settle）与**会话重置**（`reset`/`releaseSession(sessionId)`：忘掉该 context 的持久化会话 id，使下一次回合新建）。缺少任一能力时必须如实不报（`capabilities()` 中为 false / 方法不存在），MUST NOT 用空实现冒充。

#### Scenario: 思考与工具更新可作为脉冲

- **WHEN** 一个回合在首字节前只产生 `agent_thought_chunk`，或只产生 `tool_call` / `tool_call_update` / `plan` / `usage_update`
- **THEN** 适配器 MUST 通过脉冲通道通知调用方；助手文本 MUST 保持为空，不得把思考内容当正文

#### Scenario: 取消不杀进程

- **WHEN** 调用方在回合进行中调用 `cancelTurn(sessionId)`
- **THEN** 适配器 MUST 发出协作式取消并让原回合以 `stopReason: "cancelled"` settle；MUST NOT 在该调用里杀掉 runtime 进程

#### Scenario: 重置让下一次回合新建

- **WHEN** 调用方调用 `reset(sessionId)`（或 `releaseSession`）
- **THEN** 该 context 的持久化会话 id MUST 被遗忘；下一次 `turn` MUST 新建 agent 侧会话，而不是重挂旧会话

### Requirement: ACP 的会话重挂按 wire 宣告的能力门控并回报结果

ACP 适配器 SHALL 分开处理两种能力：`agentCapabilities.loadSession` 门控 `session/load`（会重放历史）；`agentCapabilities.sessionCapabilities.resume` 门控 `session/resume`（不重放）。MUST NOT 用 `loadSession` 的真假去决定是否发 `session/resume`。每次建立（新建或重挂）后，回合结果 MUST 携带 `resumed: "resume" | "load" | "new"`，供调用方判定上下文是否真的保住。

#### Scenario: 宣告 resume 才发 session/resume

- **WHEN** initialize 响应含 `sessionCapabilities.resume`
- **THEN** 适配器 MUST 用 `session/resume` 重挂，并在结果中回报 `resumed: "resume"`

#### Scenario: 只宣告 loadSession 时走 load 或新建

- **WHEN** initialize 响应只有 `loadSession: true`、没有 `sessionCapabilities.resume`
- **THEN** 适配器 MUST 发 `session/load`（接受历史重放被丢弃）或直接 `session/new`；MUST NOT 发 `session/resume`

#### Scenario: 重挂失败不得静默冒充

- **WHEN** `session/resume` / `session/load` 失败并 fallback 到新建
- **THEN** 结果 MUST 回报 `resumed: "new"`；适配器 MUST NOT 让调用方以为会话已保住

### Requirement: 内置 harness 经内核运行层被直接注册并驱动

内核的会话运行层 SHALL 能直接注册一个内置 harness adapter（经既有 `assertAdapter` 校验）并驱动一轮 turn，SHALL NOT 要求该 adapter 经由某个宿主产品的私有 manager 才能运转。host 对 adapter 的接线 SHALL 限于提供 spawnSpec / clientFactory 等构造参数。

#### Scenario: adapter 不经宿主 manager 也能跑

- **WHEN** 不做任何宿主 manager 接线，只用运行层注册内置 adapter 并 turn
- **THEN** 会话跑通一轮，返回文本与 usage，无宿主私有 manager 参与

#### Scenario: 负例——只有宿主 manager 能驱动即违约

- **WHEN** 内置 adapter 只能在某宿主产品的 manager 内部被驱动，离开它无法起会话
- **THEN** 判定未满足「内置 harness 可被内核运行层直接注册并驱动」

### Requirement: 用户 provider 优先注入 harness

当调用方提供用户自带的 provider（baseUrl + apiKey + model）时，运行层 SHALL 把它注入所选 harness 的 spawn 环境，MUST NOT 改用平台托管凭证；凭证解析 SHALL 走经济路由的固定链序（请求显式 → 用户 provider → 平台便捷登录 → 无）。

#### Scenario: provider 注入而非替换

- **WHEN** 以自定义 baseUrl + apiKey 起一个 ACP 会话
- **THEN** harness 进程的环境携带该 baseUrl 与 key，模型调用指向它

#### Scenario: 负例——平台凭证覆盖用户 provider 即违约

- **WHEN** 调用了提供用户 provider 的会话，但实际使用了平台托管凭证
- **THEN** 判定违约

### Requirement: ACP 执行面托管 = catalog 记录、allowlist 映射与物化三件套齐备

一条 harness 出现在 runner 的 heartbeat 托管集合中 SHALL 以「三件套齐备」为准：catalog 有成套 `execute` 段（adapter=acp + layout + names）、runner 侧 allowlist（`AGENT_RUNNER_ACP_COMMANDS`）有该 name 的启动命令映射、物化层有该 harness 的 layout 落位实现。三者由同一条 catalog 记录驱动——layout 落位优先消费 catalog `install` 面已声明的落位字段（instructions/commands 的落位文件与目录），layout 实现内 SHALL NOT 为单个 harness 硬编码第二条落位表；缺任一件的 harness MUST NOT 进托管集合，且部署与岗位轮对它的拒绝沿用 `harness_not_hosted_here` 结构化失败，MUST NOT 以「adapter 名字存在」或「命令已在 allowlist」单独为据放行。

#### Scenario: 三件套齐备才进 heartbeat

- **WHEN** 一条 harness 的 catalog execute 段、allowlist 映射、layout 落位三者齐备且 rig 真跑通过
- **THEN** runner 的 heartbeat 托管集合含该 harness，部署与岗位轮可声明使用它

#### Scenario: allowlist 有命令但 catalog 无 execute 段不放行

- **WHEN** `AGENT_RUNNER_ACP_COMMANDS` 含某 harness 的映射而该 harness 的 catalog 记录无成套 execute 段
- **THEN** 该 harness 不进托管集合，声明它的部署被结构化拒绝

#### Scenario: layout 落位由 catalog install 声明驱动

- **WHEN** 一个 ACP harness 的 layout 物化执行
- **THEN** persona 与各模块落位文件/目录取自该 harness catalog `install` 面的落位声明，物化层无该 harness 专属的硬编码落位表

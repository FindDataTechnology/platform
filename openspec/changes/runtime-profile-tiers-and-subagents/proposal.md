# Proposal

## Why

常驻与对外服务的 agent 现在只有**一种**运行时形状：`standard` 组合（33 行插件）+ 全量 MCP（上限软 22/硬 30）+ 全量工具面 + 底座默认挂载的 4 行子代理工具。这个形状是为「人类在自己的编辑器里用」设计的，不是为「数百个 agent 常驻、很多人访问」设计的。三处浪费是可测的：

1. **每个常驻进程都为不需要的能力付内存。** 实测 child 新鲜 117-136MB、每个 MCP sidecar 55-60MB 且串行 init ~1.5s/个（`docs/facet-wanxing-roadmap.md:196-199`）。接待类角色要的是语料 + 问询，却背着 bash/fs/web/subagent 全套。
2. **只有一档，没有中间档。** 已有的 `serving.toolFace: "chat"` 只裁工具行，不动组合层与 MCP 启动集；`MCP_STARTUP_CORE_NAMES` 藏在环境变量里；`maxActiveSubagents` 用上游默认 8 且没有任何人声明。三个旋钮各在代码里，不能被 pack 声明、不能被部署覆盖。
3. **子代理能力已在上游装好，平台层一个都没用。** `dsh-base` 已挂 `subagent` + spawn/fork provider + `tool-subagent`/`subagent_fork`/`tool-subagent-control`，支持 per-child `agentPreset` 与 `agentOptions{provider,model,effort,maxTokens}`。一个部署着的 agent 现在无法"孵化一个便宜的、用别的人格或别的模型的子分身"来完成一次活——而这正是低消耗完成同样动作的原生形状。

而且：**「省了多少」今天证不出来。** 子会话在 `server/dsh-events.js:407` 被显式丢弃（`anything else (subagent children, unclaimed) → captured/dropped`），token 只在父回合收尾时落一行、取的是最后一步 usage。子代理一旦被打开，它的花费既不可归因也不可审计 —— 打开一个计量黑洞比不打开更糟。

## What Changes

**A. 具名运行时配置档（tier）：一份数据，三层解析**

- 新增 `runtimeProfile` 词汇，落 `harness-catalog.json` 每个 harness 的 `execute` facet（dsh 有 4 个旋钮，ACP 系只有 model+MCP，没有的旋钮 = 不存在，不是默认值）。
- 内置三档，全部是**对标准组合的声明式缩减**（沿用 `toolFace` 的纪律：只许新增 disable/replace 表，不许开新代码分支）：`standard`（现状，逐字节等价）、`service-minimal`、`service-reception`。
- 每档四个字段：`composition`（插件行集）、`toolFace`（已有）、`mcpStartup`（core/all，把 `MCP_STARTUP_CORE_NAMES` 从 env 提上来）、`subagents`（槽位数）。
- 解析顺序照抄 `agent-fleet-carrier`：`agent.serving.runtimeProfile` → `${pack 级默认}` → 部署 `config_overrides` → `standard`。
- 发布门拒「声明了该 harness 没有的面」：pack 对 ACP harness 声明 `runtimeProfile: "service-minimal"` → 结构化拒绝（形状同 `HARNESS_NOT_EXECUTABLE`）。

**B. 服务面子代理：按档开、按档配、按档计量**

- 子代理从"底座默认挂载"变为 **tier 声明**：`subagents: 0` 时 `tool-subagent*` 行与 chat 面的 disable 表彻底一致（删掉硬编码在 `TOOL_FACE_DROPS.chat` 里的那 4 行，改由档位推导），`subagents: N` 时 `maxActiveSubagents = N`。
- 子代理可选**独立人格与独立模型**（`agentPreset` / `agentOptions`）；档位声明允许的集合，不由模型凭空挑。
- **逃逸闸**：子代理继承父的工具面与 MCP 可见性，不得成为绕过 `toolFace`/`allowTools`/操作员面的通道；chat 面档位默认 `subagents: 0`。

**C. 子会话计量：让"省了"可被证**

- 子会话的回合落**自己的**一行，带 `parent_session` / `parent_turn_id` 反链（`server/dsh-events.js` 的丢弃分支改为落账）；父回合行不再把子会话的花费算进自己。
- 判据是双读数：一次 fan-out 的 Σ(子行) + 父行 与词元侧真数对得上；不是"看起来有行"。

**D. 明确不做（本 change 范围外）**

- **对外 caller 的 accept-then-async**（`message/send` 立刻回 `task_id` 不等回合收尾）：这是协议面改动，与本 change 的资源目标正交，另立。本 change 里"不用一直等 session"指的是**进程内一次性子代理**——它在父回合内完成，不新增常驻服务、不新增会话。
- **外部 harness 子代理**（ACP child 跑 Codex/Claude Code）：provider 包在上游存在，但计费与准入面未定，另立。
- **重会话（480-540MB）的压缩策略**：那是日滚动/纪要的题，tier 治不了。

## Capabilities

### New Capabilities

- `runtime-profile-tier`: 具名运行时配置档的定义、数据化缩减纪律、三层解析与 harness 能力门；含档位对 MCP 启动集/工具面/子代理槽位的作用面。
- `serving-subagent-lane`: 服务面进程内子代理的声明与运行——槽位准入、子代理独立人格/模型、工具面与 MCP 可见性不逃逸、子会话计量的归属链。

### Modified Capabilities

- `agent-runner`: 新增「子会话回合独立计量并反链父回合」，并要求 tier 的子代理槽位由 runner 落实到 runtime 组合（现有 `Requirement: Turn events carry session and token attribution` 不覆盖子会话，需求是新增）。
- `a2a-agent-serving`: 服务契约新增可选键 `serving.runtimeProfile`；现有「服务契约可声明会话工具面」中 chat 面裁掉子代理行的规则改为**由档位推导**（否则两处会打架）。
- `harness-catalog`: `execute` facet 新增 `runtimeKnobs` 词汇面（该 harness 上存在哪些档位旋钮），使「没这个面就拒」有单一真源。

## Impact

- `lib/harness-catalog.json` + `lib/harness-catalog.js`（词汇与校验）
- `lib/pack-manifest.js`（`SERVING_KEYS` 加 `runtimeProfile`；发布门能力校验；`SERVING_TOOL_FACES` 语义扩展）
- `lib/agent-serving.js`（descriptor 携带解析后的档位；三层解析）
- `dsh-profile.js`（`standardCompositionRows` 旁增档位行集；`writeToolFacePatch` 与档位共用一张减量表；MCP 启动集与 `maxActiveSubagents` 落 patch）
- `agent-runner/compose.js` / `manager.js`（物化时按档位组合；子代理槽位与允许的人格/模型集合）
- `server/dsh-events.js` + `server/usage-telemetry.js`（子会话行与反链；父行不再吞子花费）
- 前端：档位在选择/配置面的读示（哪一档、来源是声明还是覆盖）
- 无新依赖；不改 dsh-matrix 钉版；不新增 k8s 清单
- **先测后写**：档位省多少 RSS/启动时间必须真机对照（`standard` vs `service-minimal` 同一 agent），测不出显著差异则本 change 的档位部分降级或撤回——这条写进 tasks 的第一个门。

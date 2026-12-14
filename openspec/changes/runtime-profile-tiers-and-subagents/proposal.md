# Proposal

## Why

常驻与对外服务的 agent 现在只有**一种**运行时形状：`standard` 组合（33 行插件）+ 全量 MCP + 全量工具面 + 底座默认挂载的 4 行子代理工具。这个形状是为「人类在自己的编辑器里用」设计的，不是为「数百个 agent 常驻、很多人访问」设计的。本 change 聚焦两条可独立交付的价值：

1. **子代理能力已在上游装好，平台层一个都没用。** `dsh-base` 已挂 `subagent` + spawn/fork provider + `tool-subagent`/`subagent_fork`/`tool-subagent-control`，支持 per-child `agentPreset` 与 `agentOptions{provider,model,effort,maxTokens}`。一个部署着的 agent 现在无法"孵化一个便宜的、用别的人格或别的模型的子分身"来完成一次活——而这正是低消耗完成同样动作的原生形状。
2. **子代理花费今天不可归因、不可审计。** 子会话在 `server/dsh-events.js:407` 被显式丢弃（`anything else (subagent children, unclaimed) → captured/dropped`），token 只在父回合收尾时落一行、取的是最后一步 usage。子代理一旦被打开，它的花费既不可归因也不可审计 —— 打开一个计量黑洞比不打开更糟。

### 组合缩减轴：已实现并真机测量，未采纳

最初设想的第三条价值是「按档位裁掉不需要的组合行 / 工具面 / MCP 启动集，从而省内存、快就绪」。这条轴已按声明式减量表实现，并在真机上做了 `standard` vs `service-minimal` 同人格同模型对照测量（夹具见下与 `notes/runtime-profile-measurement.md`）：

- dsh 子进程 RSS（`/proc/<pid>/status` `VmRSS`，PID1 主管进程单列、不计入档位差）：唯一一轮真实回包后的稳态 std 239.4MB / min 216.3MB，降幅 **23.1MB**；后续两轮上游 502/503/429/3m 预算超时未拿到回包（错误路径样本）峰值差 26.4MB、稳态差 28.8MB。**所有观测样本降幅均 < 60MB 判据线**。
- 就绪分段：runner A2A 路径不经 cell bridge，platform 日志无关联 `[wake] profile=/spawn+handshake=` 行；回合延迟被上游错误主导，无档位改善信号。
- MCP roster：探针 manifest 未声明 MCP，live roster 差值不可观；启动集对照只以离线 patch 指纹为准（std 2 行 / min 1 行）。

**裁决：composition / toolFace / mcpStartup 组合缩减轴本 change 不采纳**（降幅未达 60MB 门、就绪无改善）。档位表与 `service-minimal` 物化产物**保留在代码里**、默认 `standard` 逐字节等价不变，仅在文档中标注 measured-not-adopted；不在本轮把已出到一半的片与代码改得不一致。后续若要重启组合缩减，需在健康上游上补 ≥2 轮真实回包回合复核稳态水位与就绪分段，再单独立项。

## What Changes

**A. 具名运行时配置档（tier）：一份数据，三层解析（承载面，保留）**

- 新增 `runtimeProfile` 词汇，落 `harness-catalog.json` 每个 harness 的 `execute` facet（dsh 有 4 个旋钮，ACP 系只有 model+MCP，没有的旋钮 = 不存在，不是默认值）。
- 内置三档：`standard`（现状，逐字节等价）、`service-minimal`、`service-reception`。档位四轴字段在数据层保留；其中 composition/toolFace/mcpStartup 缩减为 measured-not-adopted（见上），`subagents` 轴是本轮交付主张。
- 解析顺序照抄 `agent-fleet-carrier`：`agent.serving.runtimeProfile` → `${pack 级默认}` → 部署 `config_overrides` → `standard`。
- 发布门拒「声明了该 harness 没有的面」：pack 对 ACP harness 声明 `runtimeProfile: "service-minimal"` → 结构化拒绝（形状同 `HARNESS_NOT_EXECUTABLE`）。

**B. 服务面子代理：按档开、按档配、按档计量（保留）**

- 子代理从"底座默认挂载"变为 **tier 声明**：`subagents: 0` 时 `tool-subagent*` 行与 chat 面的 disable 表彻底一致（删掉硬编码在 `TOOL_FACE_DROPS.chat` 里的那 4 行，改由档位推导），`subagents: N` 时 `maxActiveSubagents = N`。
- 子代理可选**独立模型**（`agentOptions`）；档位声明允许的模型集合，不由模型凭空挑。v1 不开人格白名单（见 D8）。
- **逃逸闸**：子代理继承父的工具面与 MCP 可见性，不得成为绕过 `toolFace`/`allowTools`/操作员面的通道；chat 面档位默认 `subagents: 0`。

**C. 子会话计量：让"省了"可被证（cell 路径保留；runner 挂钩另立）**

- 子会话的回合落**自己的**一行，带 `parent_session` / `parent_turn_id` 反链（`server/dsh-events.js` 的丢弃分支改为落账）；父回合行不再把子会话的花费算进自己。
- 判据是双读数：一次 fan-out 的 Σ(子行) + 父行 与词元侧真数对得上；不是"看起来有行"。
- **runner A2A 路径的子会话落表挂钩不在本 change 实现**：现状落表调用全仓仅 `server/dsh-events.js:457` 一处，`agent-runner/` 无子会话落表挂钩，runner 回合不写 cell `app.db`。该缺口由新 proposal `subagent-metering-runner-hook`（`openspec/changes/subagent-metering-runner-hook/`）承接，本 change 的 5.3 真机对账标 BLOCKED 并指到该 proposal。

**D. 明确不做（本 change 范围外）**

- **对外 caller 的 accept-then-async**（`message/send` 立刻回 `task_id` 不等回合收尾）：这是协议面改动，与本 change 的资源目标正交，另立。本 change 里"不用一直等 session"指的是**进程内一次性子代理**——它在父回合内完成，不新增常驻服务、不新增会话。
- **外部 harness 子代理**（ACP child 跑 Codex/Claude Code）：provider 包在上游存在，但计费与准入面未定，另立。
- **重会话（480-540MB）的压缩策略**：那是日滚动/纪要的题，tier 治不了。
- **组合缩减轴的重启采纳**：需健康上游复测达标后另立；本 change 不把 measured-not-adopted 的缩减承诺为交付能力。

## Capabilities

### New Capabilities

- `runtime-profile-tier`: 具名运行时配置档的定义、数据化纪律、三层解析与 harness 能力门；`subagents` 槽位轴为本轮交付，composition/toolFace/mcpStartup 缩减为 measured-not-adopted。
- `serving-subagent-lane`: 服务面进程内子代理的声明与运行——槽位准入、子代理模型白名单、工具面与 MCP 可见性不逃逸、子会话计量的归属链。

### Modified Capabilities

- `agent-runner`: 新增「子会话回合独立计量并反链父回合」的 cell 侧落账；runner 路径子会话挂钩见 `subagent-metering-runner-hook`。tier 的子代理槽位由 runner 落实到 runtime 组合（现有 `Requirement: Turn events carry session and token attribution` 不覆盖子会话，需求是新增）。
- `a2a-agent-serving`: 服务契约新增可选键 `serving.runtimeProfile`；现有「服务契约可声明会话工具面」中 chat 面裁掉子代理行的规则改为**由档位推导**（否则两处会打架）。
- `harness-catalog`: `execute` facet 新增 `runtimeKnobs` 词汇面（该 harness 上存在哪些档位旋钮），使「没这个面就拒」有单一真源。

## Impact

- `lib/harness-catalog.json` + `lib/harness-catalog.js`（词汇与校验）
- `lib/pack-manifest.js`（`SERVING_KEYS` 加 `runtimeProfile`；发布门能力校验；`SERVING_TOOL_FACES` 语义扩展）
- `lib/agent-serving.js`（descriptor 携带解析后的档位；三层解析）
- `dsh-profile.js`（档位行集；`writeToolFacePatch` 与档位共用一张减量表；MCP 启动集与 `maxActiveSubagents` 落 patch）
- `agent-runner/compose.js` / `manager.js`（物化按档位；子代理槽位与允许的模型集合）
- `server/dsh-events.js` + `server/usage-telemetry.js`（子会话行与反链；父行不再吞子花费）
- 前端：档位在选择/配置面的读示（哪一档、来源是声明还是覆盖）
- 无新依赖；不改 dsh-matrix 钉版；不新增 k8s 清单

## 测量夹具（1.2 真机对照，measured-not-adopted 依据）

- 环境：ns `fd-prod`，context `cheap`；runner-c pod `agent-runner-c-5f5b478c77-rmzvc`；镜像 `ccr.ccs.tencentyun.com/law-bench/platform:sha-2962897`（源 main `3ea3e6f6e`，不含 `57cf174de`）；模型 `deepseek-v4.1-flash`；`AGENT_RUNNER_HOME=/data`，端口几何 base `8891` / span `32`。
- 探针：`scripts/probe-runtime-profile-live.mjs`（pod 内 `cd /app && node scripts/probe-runtime-profile-live.mjs [--resume]`）。部署两个合成 agent：同一人格、同一模型、无 skills、无声明 MCP；`std` 不声明档位（standard 基线），`min` 声明 `serving.runtimeProfile: "service-minimal"`。
- 采样口径：dsh 子进程身份锚点为 cmdline `--patch <home>/profiles/platform/*.patch.yml` 带 per-agent home 路径；RSS 直读 `/proc/<pid>/status` `VmRSS`；PID1 runner 主管进程单列，不计入档位差。
- 轮次：1 轮真实回包对照 + 2 轮上游错误路径（502/503/429/3m 预算超时）。读数、边界与复测解除条件见 `notes/runtime-profile-measurement.md`。

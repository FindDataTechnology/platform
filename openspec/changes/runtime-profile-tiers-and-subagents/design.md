# Design

## Context

现状的运行时形状是**硬编码在三条路径里**，而不是一处数据：

| 面 | 现在在哪 | 形态 |
|---|---|---|
| 组合层插件行 | `dsh-profile-template/standard.agent.cordis.yml`（33 行，每 persona 克隆只换 persona 段） | 数据 ✓ |
| 工具面裁剪 | `dsh-profile.js:4027 TOOL_FACE_DROPS.chat`（14 行 disable，其中 4 行是子代理） | 数据，但**与档位无连接** |
| MCP 启动集 | `dsh-profile.js:1059 MCP_STARTUP_CORE_NAMES` + env `MCP_STARTUP_CORE` | 代码常量 + env |
| 子代理槽位 | 上游底座默认 `maxActiveSubagents: 8`（`dsh-base` 未覆盖），平台**一个也没声明** | 隐形默认 |

约束（都已实测，不改）：

- 空闲会话边际内存 ≈ 0（32 会话 89-116MB，低于 boot 基线）；常驻成本是**进程地板 + MCP sidecar**（55-60MB/个，串行 init ~1.5s/个）；重会话 480-540MB 由上下文长度决定，档位治不了。
- 组合变更在 cell 侧走 restart（`docs/agent-runtime-lifecycle.md` 的 config-apply 阶梯），runner 侧走 drain-and-respawn。档位换档 = 组合变更，**不引入新生效机制**。
- `dsh-agent-preset-registry` 是**一份进程级注册表 + 每会话选一个 preset**；per-session preset 已能工作（pod 模式），但组合层（bundle 行）是进程级。所以「档位」只能是**进程级组合**，不能是会话级——这是本设计的硬边界。

## Goals / Non-Goals

**Goals:**

- 档位表与减量表成为**唯一裁量真源**：`TOOL_FACE_DROPS`、MCP 启动集、子代理槽位都从它派生，不再有第二份清单。
- 新增一档 = 改数据；`subagents` 槽位轴本轮交付。
- 服务面子代理可用、可限、不可逃逸、可计量。
- 默认零变化：不声明 → 与今天逐字节一致。

**Measured-not-adopted（组合缩减轴）:**

- composition / toolFace / mcpStartup 缩减已实现并真机测量（夹具见 proposal「测量夹具」与 `notes/runtime-profile-measurement.md`）：同人格同模型对照降幅 23.1MB（唯一真实回包稳态；错误路径峰值差 26.4 / 稳态差 28.8MB），全部 <60MB 门；runner A2A 路径无就绪分段改善信号。该缩减**不作为本轮交付承诺**；代码与档位表保留在 `standard` 默认之后、逐字节等价不变。重启采纳需健康上游复测达标后另立。

**Non-Goals:**

- 不引入**会话级**档位（组合层是进程级的；会话级 persona 已有 preset 机制，两条别混）。
- 不做对外 caller 的 accept-then-async（另立）。
- 不接外部 harness 子代理（ACP child → Codex/Claude Code；provider 包在上游，计费/准入面另立）。
- 不改 dsh-matrix 钉版、不加 k8s 清单、不引入新依赖。

## Decisions

### D1 · 档位 = 四轴字段落一份 JSON 数据 + 各 harness 的旋钮清单（组合缩减轴 measured-not-adopted）

```
lib/runtime-profiles.json            ← 档位表（version, tiers[]）
  tiers[]: { id, name, description,
             composition: "standard" | "minimal",
             toolFace:    "full" | "chat",
             mcpStartup:  "all" | "core",
             subagents:   0..8 }
lib/harness-catalog.json             ← 每个 execute facet 增 runtimeKnobs
```

四轴字段在数据层保留；本轮交付主张只落在 `subagents` 轴。`composition` / `toolFace` / `mcpStartup` 缩减已实现并真机测量，降幅未达 60MB 门、就绪无改善，标 measured-not-adopted（见 Goals 段与测量夹具），不承诺为本轮交付能力。代码不删：`standard` 档四轴取现状常量、物化产物逐字节等价。

`composition` 的两档**不是新写一份 33 行 YAML**：`minimal` 是「对 `standardCompositionRows()` 的一张 disable 清单」。理由：如果 minimal 是独立文件，它会随上游 dsh 行名漂移而腐化，且没人能说出它比 standard 少了什么；用 disable 表则差异在数据里可见，且上游增行时 minimal 自动继承（要裁的话加一行到表里）。

否决的替代：直接抄 `dsh-web-app/presets/minimal.patch.yml`（12 行）。那是给人编辑器的 UI 最小集，缺 `system-prompt`/`tools`/`agent`/`agent-loop`/`skill` 等运行时必备行，拿来当服务档会直接起不来；且它的行名与本仓模板不同源。

### D2 · 解析顺序照抄 carrier，不发明第二套

`serving.runtimeProfile` → pack 默认 → 部署 `config_overrides.runtimeProfile` → `standard`。

与 `agent-fleet-carrier`（member → fleet → env → auto）同形。理由：这个工作区已经有一处三层解析，再写一种迟早不一致；而且 carrier 的 fail-open 纪律（配置永不拒绝一次回合）在这里**不适用**——档位错了应该拒绝部署，不是运行期回退。这个差异要在 design 里写明：carrier 是运行期路由，档位是物化期声明。

### D3 · harness 旋钮 = 目录声明，缺失即不存在

`execute.runtimeKnobs` 是必填（可为空数组）。ACP 系只有 `["mcpStartup"]` 加模型面（模型不在档位四轴里，是既有 `config_overrides.model` 的事）；dsh 四轴全有。

判定分两档：
- **需要该旋位才能成立**的档位声明 → 发布门结构化拒绝（形状照 `HARNESS_NOT_EXECUTABLE`）。
- **该旋位只是惰性**（档位有值但 harness 不管）→ 物化 warning 逐项点名。

理由：dsh-only 的档位若被 ACP 静默吃成"什么都没发生"，用户会以为省了内存而实际没有——这正是 `criterion-must-fire-on-real-data` 要防的形态。

### D4 · 子代理槽位与工具面同源，不做第二份名单

`TOOL_FACE_DROPS.chat` 里现在的 4 行（`tool-subagent`、`tool-subagent-fork`、`tool-subagent-list-agents`、`tool-subagent-control`）**删掉**，改为：

```
可见子代理工具 = (toolFace 未裁子代理) ∧ (tier.subagents > 0)
```

实现上仍产出同一份 `tool-face.patch.yml`（disable 行）——执行面不改，只是**行的来源**从硬编码换成推导。这样 `a2a-agent-serving` 里"chat 面裁掉子代理行"与"档位槽位"两个声明不会打架：槽位 0 尽量赢，并留一条声明不一致记录。

### D5 · 子代理的人格/模型白名单来自档位数据，不暴露两个工具

`dsh-base` 同时挂了 `tool-subagent`（spawn）与 `tool-subagent-fork`（fork）。**建议只在服务面暴露一个**（spawn），理由：

- 两个工具 = 两份 schema 成本 + 模型会在"要不要继承历史"上乱猜；
- fork 刻意不支持 model 选择（保 KV 前缀复用），与"用便宜模型跑一次性子活"直接冲突；
- 服务面的子代理本来就是一次性、无父历史依赖的活。

档位数据里 `subagents: { max: N, presets: [...], models: [...] }`（v1 允许简写成整数 = 只用默认人格与父模型）。模型面走 `agentOptions`，人格面走 `agentPreset`；不在白名单内的选择由平台在派发前拒绝——这段**不在上游**，是平台补的 gate（上游 README 明确说 `allowedAgentPresets` 由模型挑，我们要的更窄）。

### D6 · 子会话计量落平台侧，不落 runner 侧

runner 的 `tasks` 登记表是**内存态且按 agentKey**，不承载历史；把子会话行写进 runner 等于让它变成第二个账本。所以：

- **runner**：把子会话回合的 `turn_ended` 事件（已有，`agent-runner/spec` 的 token attribution）与归属键一起上抛；不需要新表。
- **platform**（`server/dsh-events.js`）：把现在 `notifSid && !isWebScoped → drop` 的分支改成"若是子会话且有归属键 → 落计量行"，父行不再合并。

归属键的来源：派发时由平台在父回合上下文里写死并发给桥（形状同既有的 `X-Delegation-Depth` 思路），子会话的 `subagent/descriptor` 事件里上游本就带父会话身份——两处取一处，优先取上游的（不可伪造）。

### D7 · 换档 = 组合变更，复用既有重启/排水路径

不新增热切换。cell 侧走 `config-apply` 的 `restart:preset` 同族阶梯（组合层变更本就要求重启）；runner 侧走 drain-and-respawn（`a2a-agent-serving` 的 upgrade in place）。

## Risks / Trade-offs

| 风险 | 缓解 |
|---|---|
| **minimal 档实测省不了多少 RSS** → 一套配置语言白造 | 已按测量门真机对照：降幅 23.1MB（错误路径 26.4/28.8MB）<60MB、就绪无改善，组合缩减轴撤回、只保留 `subagents` 轴；代码与档位表保留在 standard 默认之后，默认逐字节等价不变 |
| disable 表随上游行名漂移而静默失效（行名改了就裁不掉，且不报错） | 物化时校验 disable 的每一行在上游组合里**存在**；不存在则 warn（软）+ 合同探针（硬）。这条比"裁对了"更值得测，因为失败方向是**多开能力**，不是少开 |
| 子代理成为工具面逃逸口（安全） | `serving-subagent-lane` 的"子集"要求 + 合同：对 chat 面 agent 派发子代理后断言其工具面仍无 bash/fs |
| 父行与子行的 token 双算或漏算 | 双读数判据（Σ子行 + 父行 = 词元真数）；父行改为"只算父会话自身"是行为变更，需回归既有 fan-out 场景 |
| ACP 上档位半生效，用户以为省了 | D3 的拒绝/点名两档 + 物化 warning；文档矩阵对 harness 的档位支持如实列出 |
| `runtimeKnobs` 新增必填字段会让既有 harness 记录的校验失败 | 校验容忍缺失 = 空数组（等价"全不支持"），但 dsh/ACP 两条必须显式补齐并有测试盯着 |
| 档位与 persona preset 语义混淆（两者都叫"配置"） | 命名与读面区分：档位是**运行时形状**（进程级、需重启），preset 是**人格**（会话级、可热切）。读面各自标明作用域与生效方式 |

## Migration Plan

1. **测量门（已完成，未达门）**：同一 agent，`standard` vs 候选 minimal，量 RSS / 就绪分段 / MCP 数。实测降幅 <60MB、就绪无改善 → 组合缩减轴撤回，只保留子代理轴；读数见 `notes/runtime-profile-measurement.md`。
2. `runtime-profiles.json` + `runtimeKnobs` + 读面：全加、默认 `standard`，**无行为变化**即可先上。
3. 子代理轴（`subagents`）接线：默认值保持上游 8 → 改为档位值（`standard` 档 = 8，逐字节等价）。
4. 子会话计量（独立于档位，可先做）：这一项本身就是价值，且是验收其余部分的前提。runner A2A 路径挂钩另立 `subagent-metering-runner-hook`。
5. 接待档 `service-reception` 真机验收：**不在本轮交付**（依赖被撤的组合缩减轴；待组合轴复测达标或接待面单独立项后再做）。
6. 回滚：所有档位降到 `standard` 即回到今天；`runtime-profiles.json` 可整体置空（空表 = 只有 standard）。

## 已裁定的两个岔口（原 Open Questions）

**D8 · v1 子代理只开模型面，不开人格白名单。** 子代理 = 同人格、可选更便宜的模型。`agentPreset`/`allowedAgentPresets` 的面不暴露给服务面。理由：人格白名单要多一层准入与一组 preset 引用校验，而"用便宜模型跑一次性子活"已经是 token 消耗的主要杠杆；人格另立一个 change 再说。档位数据因此写成 `subagents: { max: N, models: [...] }`，`models` 省略 = 跟随父模型。

**D9 · `mcpStartup: core` 只声明"模式"，核心集仍归部署配置。** 档位数据给的是 `core | all` 这个模式，**哪几个 server 属于核心**是由该部署实际装了什么决定的（不同包核心集不同），因此核心集继续由部署配置（现 `MCP_STARTUP_CORE`）给出，档位不复制那份清单。单一是"核心集"的单一来源，档位只是选择使用它。

**D9b · 就绪后补挂 deferred server 移出本 change。** core 档「就绪后把非核心 server 补挂进运行中子代理」的后挂载分段不在本 change 计分：cell 路径既有 deferred 轮（`deferredTier` 二次写 + 重启/热替换 + 重读 registry），runner/compose 路径缺同语义的就绪后交付阶段。该能力由新 proposal `deferred-mcp-mount-after-ready`（`openspec/changes/deferred-mcp-mount-after-ready/`）承接，本轮只落 proposal + specs，不实现代码。本 change 的 core 轴只保证离线启动集过滤，all 档逐字节等价。

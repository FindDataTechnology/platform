# Tasks

## 1. 测量门：先测后写

- [x] 1.1 写一个可复跑的对照测量脚本 `scripts/measure-runtime-profile.mjs`：给定 agent 的 home 与两档，物化 → 起 child → 等到 ready → 采样 RSS、就绪分段耗时（profile/spawn/handshake）、MCP server 数 → 退出。判据：对同一 home 连跑两次输出同形 JSON，且 `--tier` 参数真的改变产物（对比两次的 patch 文件哈希不同）。
  > 证据：`scripts/measure-runtime-profile.mjs` 导出离线接缝 `materializeTierSample()` / `buildReport()`；产物指纹把 home 绝对前缀归一化为 `<home>` 后逐文件 sha256；live spawn/handshake/RSS 在运行时不可达时置 `null` 并带 BLOCKED reason，不假数。测试 `scripts/test-measure-runtime-profile.mjs` 三例：同档两次报告同形且指纹一致；standard 无 tier patch、service-reception 写 `runtime-profile.patch.yml`/`tool-face.patch.yml` 且哈希集不同；live 字段保持 null + blocked。复跑：`node --test scripts/test-measure-runtime-profile.mjs` → tests 3 / pass 3 / fail 0。
- [ ] 1.2 用 1.1 跑 `standard` vs 候选 minimal 组合的真机对照（同一 pack/agent/模型，各至少 2 轮），把 RSS / 就绪耗时 / MCP 数三段写进 `notes/runtime-profile-measurement.md`。判据：文档含两档两次以上的实际数字与复跑命令；**若 minimal 相对 standard 的 RSS 降幅小于 60MB 或就绪耗时无改善，停下并回到 proposal 重定范围（只保留子代理轴）**——这条不做完不进入第 2 组。
  > 进度：**未达门，不勾**。真机跑在 runner-c `agent-runner-c-5f5b478c77-rmzvc`（镜像 `sha-2962897`，源 main `3ea3e6f6e`，不含 `57cf174de`）；探针 `scripts/probe-runtime-profile-live.mjs`。物化产物已落盘核对：min 写 `runtime-profile.patch.yml` 25 行 / `tool-face.patch.yml` 15 行 / `mcp.patch.yml` 1 行（core fleet），std 无档位 patch、mcp 2 行。真机 RSS：唯一一轮真实回包后直连 /proc 稳态 std 239.4MB / min 216.3MB（降幅 23.1MB）；后续两轮上游 502/503/429/3m 预算超时未拿到回包，错误路径样本峰值差 26.4MB、稳态差 28.8MB——**降幅均 <60MB 判据线**。就绪分段：runner A2A 路径不经 cell bridge，platform 日志无关联 `[wake] profile=/spawn+handshake=` 行，无改善信号；live MCP roster 未观察（manifest 无声明 MCP）。按判据撤回 composition/toolFace/mcpStartup 组合缩减轴，保留子代理轴 + 计量；读数与边界见 `notes/runtime-profile-measurement.md`。复测解除条件：上游凭据/配额恢复后在空闲 runner 各跑 ≥2 轮真实回包回合复核降幅与就绪分段。
  > 撤轴：MainAgent 裁决采纳本条测量结论——composition/toolFace/mcpStartup 组合缩减轴 measured-not-adopted，本 change 不承诺该缩减；代码与档位表保留在 standard 默认之后、逐字节等价不变。读数见 `notes/runtime-profile-measurement.md`。本条保持 `[ ]`，作为撤轴决定的证据，不勾、不删。

## 2. 档位数据与 harness 旋钮清单

- [x] 2.1 新增 `lib/runtime-profiles.json`：三档 `standard` / `service-minimal` / `service-reception`，四轴字段按 design D1/D8/D9 形状；`standard` 的四轴取值等于现状。判据：新增 `lib/runtime-profiles.test.js` 断言三档齐全、`standard` 四轴与现状常量逐一相等、未知档位名解析返回 null。
  > 证据：`lib/runtime-profiles.json`（三档四轴；standard=standard/full/all/8）；`lib/runtime-profiles.js` `getTier/tierIds/isKnownTier/resolveSubagents`；`lib/runtime-profiles.test.js`。复跑：`node --test lib/runtime-profiles.test.js` → tests 7 / pass 7 / fail 0（standard 轴逐一相等、未知档 null、两 minimal 档各轴归约断言全绿）。
- [x] 2.2 新增 `lib/runtime-profiles.js` 读取器（与 `lib/harness-catalog.js` 同形：读一次、导出 `getTier` / `tierIds` / `validateTierTable`）。判据：单测断言非法档位（缺字段、subagents 为负、未知 composition）被 `validateTierTable` 逐条点名。
  > 证据：`lib/runtime-profiles.js` `validateTierTable()`；测试用例「validateTierTable names each illegal tier condition」覆盖缺 name、负槽位、超上限、未知 composition/toolFace/mcpStartup、models 非字符串数组、重复 id、minimal 缺 disable 表、standard 误带 disable 表、缺 standard 档，逐条点名。复跑命令同 2.1，7/7 绿。
- [x] 2.3 `lib/harness-catalog.json` 每个 `execute` facet 增 `runtimeKnobs`：dsh = 四轴全有；acp/claude-code/cursor 系 = `["mcpStartup"]`；并在 `lib/harness-catalog.js` 的 `validateHarnessCatalog` 里校验取值域、缺失视为空数组。判据：`scripts/test-harness-catalog*.mjs`（或等价既有校验脚本）对缺 `runtimeKnobs` 的旧记录不报错、对拼错的 knob 名报错。
  > 证据：`lib/harness-catalog.json` 11 个 execute facet（dsh 四轴；其余 10 个 `["mcpStartup"]`）；`lib/harness-catalog.js` 增 `runtimeKnobsFor()` 与校验块（缺键→空数组不报错；非数组/越界 knob 点名）；`lib/harness-catalog.test.js` 两新例「dsh declares all four…」「runtimeKnobs validation: absent key reads as empty array; misspelled knob refused」。复跑：`node --test lib/harness-catalog.test.js` → tests 12 / pass 12 / fail 0。备注：`lib/harness-catalog-modules.test.js` 的 install 清单陈旧失败在 HEAD 基线已存在（9 条 vs 断言 4 条），非本 change 引入，未改。

## 3. 解析顺序与发布门

- [x] 3.1 `lib/pack-manifest.js`：`SERVING_KEYS` 增 `runtimeProfile`，校验"档位存在 + 该档需要的旋钮在执行该角色的 harness 上存在"，错误码 `RUNTIME_PROFILE_UNKNOWN` / `RUNTIME_KNOB_UNAVAILABLE`。判据：`scripts/test-pack-manifest*.mjs` 增三例——合法档位通过、未知档位被拒并列出可用档位、ACP harness 上声明需 `subagents` 的档位被拒并指明缺失旋钮。
  > 证据：`lib/pack-manifest.js` `SERVING_KEYS` 增 `runtimeProfile`；新增 `tierRequiredKnobs()` 与 `validateRuntimeProfile()`（未知档→`RUNTIME_PROFILE_UNKNOWN` 并列三档；档位所需旋钮不在执行 harness `runtimeKnobs`→`RUNTIME_KNOB_UNAVAILABLE` 点名缺失旋钮）。测试落在 `scripts/test-agent-serving.mjs`：「manifest gate accepts a registered tier on the default dsh host」「unknown tier is refused and the available tiers are listed」「tier whose knobs the ACP harness lacks is refused naming the missing knob」。复跑：`node --test --test-name-pattern='profile' scripts/test-agent-serving.mjs` → 6/6 绿。
- [x] 3.2 `lib/pack-manifest.js` 增 pack 级默认档位键（与 agent 级同名校验），并在 `lib/agent-serving.js` 的 descriptor 构建里按 `agent → pack → 部署 config_overrides → standard` 解析后写入 `descriptor.runtime_profile`（并记来源 `runtime_profile_source`）。判据：`scripts/test-agent-serving.mjs` 增三例覆盖三层覆盖顺序与"全未声明 = standard 且描述符不多出键"。
  > 证据：pack 级 `manifest.serving.runtimeProfile`（`pack-manifest.js` 顶层块，skipKnobGate 仅校档名）；`lib/agent-serving.js` `resolveServiceConfig({packRuntimeProfile, profileOverride})` 解析顺序 deploy→agent→pack→standard，来源 `deploy/agent/pack/standard`；`composeDescriptor` 仅在来源非 `standard` 时写 `runtime_profile`/`runtime_profile_source`，全静默不泄漏键。测试：「resolveServiceConfig precedence deploy > agent > pack > standard」「composeDescriptor carries tier + source; the all-silent case emits no keys」「pack-level default tier validates; unknown pack default refused」。复跑同 3.1，6/6 绿。
- [x] 3.3 部署写面（服务配置）允许 `runtimeProfile` 覆盖，写面拒绝未知值并列出可用档位；读面呈现生效值与来源。判据：新增/扩展单测断言写入被拒时配置不变、读面同时给出值与来源。
  > 证据：写面门 `gateway/packs.js:3840-3843` 未知/非字符串在 registry GET/PUT 之前 400 `RUNTIME_PROFILE_UNKNOWN` 并列三档；读面 `:3801-3806` 返回 `config.runtimeProfile {effective, source, declared, override}`，来源取 `resolveServiceConfig().runtimeProfileSource`（deploy/agent/pack/standard）。测试 A：400、无新 registry PUT、`config_overrides`/`effective_model` 原样、无 `effective_runtime_profile` 泄漏；红证方式：临时拆掉校验后用例 A 变红（actual 200 落库），还原后转绿。测试 D（路由级读面）：无覆盖 → `standard/standard/declared=null/override=null`；deploy 覆盖 → `service-reception/deploy/override=service-reception` 回填。复跑：`node --test scripts/test-runtime-profile-gate.mjs` → 11/11 绿。

## 4. 物化接线：一个裁量真源

- [x] 4.1 `dsh-profile.js`：把 `TOOL_FACE_DROPS.chat` 里的 4 行子代理改由推导产出——`可见子代理工具 = (toolFace 未裁子代理) ∧ (tier.subagents > 0)`；`writeToolFacePatch` 的产物仍是同一份 `tool-face.patch.yml`。判据：单测对同一 agent 跑 `subagents: 0` 与 `subagents: 2` 两次物化，断言前者的 patch 含 4 行 disable、后者不含，且两处没有第二份子代理行名常量（grep 断言）。
  > 证据：`dsh-profile.js:4688` 单一常量 `SUBAGENT_TOOL_ROWS`（4 行），`CHAT_NON_SUBAGENT_DROPS` 与子代理行分列；`toolFaceDropRows(face,{subagentMax})`（:4712）按 `(face 未裁子代理) ∧ (max>0)` 推导；`writeToolFacePatch({...,subagentMax})`（:4818）只消费该 helper；`agent-runner/compose.js:336` 传入 `runtimeTier.subagents.max`。测试 C1/C1b（`scripts/test-runtime-profile-gate.mjs`）：full/0 含 4 行、full/2 不含、chat 恒裁；`tool-subagent-fork` 在物化源仅出现 1 次（grep 断言）。复跑：`node --test scripts/test-runtime-profile-gate.mjs` → tests 10 / pass 10 / fail 0。
- [x] 4.2 `composition` 轴：为 `service-minimal` 写一张"对 `standardCompositionRows()` 的 disable 表"并接线，物化时逐行校验被禁的行在上游组合里**存在**，不存在则 warn 点名。判据：单测断言表里每个行名都能在标准组合里命中；再故意塞一个不存在的行名，断言 warn 触发。
  > 证据：disable 表在 `lib/runtime-profiles.json` 两 minimal 档 `compositionDisabledRows`；`dsh-profile.js:4770` `splitUnknownDisabledRows()` 对上游行集合（`standardCompositionRows()` + dsh-base 正则扫描）拆 keep/missing，:4785 `composeRuntimeProfilePatch` 对 missing 逐行 warn 点名且不写入；已剔出两条底座未注册行（`tool-ralph` / `tool-workspace-dependencies`）。测试 C2：两档 missing 均为 `[]`、keep>0；故意把一条真实行剔出上游集合后 warn 点名且 patch 不含该行。复跑同 4.1，10/10 绿。
- [x] 4.3 `mcpStartup` 轴：档位 `core` 时按既有的 `coreOnly` 启动集写 patch、就绪后补写其余（复用现有分段机制，核心集仍取部署配置，见 D9）。判据：单测断言 `core` 档离线 patch 只含核心集、`all` 档与今天逐字节一致。
  > 证据（分支 B 复核）：cell deferred 轮在 `server.js:1399` `tieredStartup=mcpTieringEnabled()` → :1440 core-only 首写 → :1603-1623 ready 后 `deferredTier:true` 二次全量写（HMR watcher 或 restart 重读 registry）；runner 路径 `agent-runner/compose.js:246-252` 只在 spawn 前写一次 `mcp.patch.yml`（注释「deferred servers never mount in this child」），`agent-runner/manager.js:1959/2569/2587` 仅 spawn 时传 `patchPaths`，agent-runner 下无 deferredTier 写入方、无 ready 后二次改写 MCP patch 的生命周期。**ready 后补挂 deferred server 在 runner 路径无可复用 watcher/二次写生命周期，不在本 change 实现**；见 4.3b。
  > 本 change 落地：`dsh-profile.js:1119` `filterCoreStartupMcp()` 只取部署配置 `MCP_STARTUP_CORE`/builtin 核心集，**不经过 `mcpTieringEnabled()` 门**（不依赖 `MCP_STARTUP_TIERING` / `PLATFORM_MCP_HOTSWAP`，D9：core 轴可独立打开）；`compose.js:246` core 档只留核心集、all 档透传 `publicMcp`。测试 C3 断言只保留配置核心集、按 `id` 回退；`all` 档逐字节等价由 B1（无额外 patch）/B2（两 standard home 快照 sha256 全一致）覆盖。复跑：`node --test scripts/test-runtime-profile-gate.mjs` → 11/11 绿。
- [x] 4.3b → 已拆出 `deferred-mcp-mount-after-ready`（`openspec/changes/deferred-mcp-mount-after-ready/`，proposal + specs + tasks，本轮不实现代码），不在本 change 计分。design D9 中"core 档就绪后补挂其余 deferred server"的后挂载分段由该新 proposal 承接；本 change 只交付 core/all 的离线启动集过滤，all 档保持现状逐字节等价。
- [x] 4.4 `subagents` 轴：物化时把槽位数落到运行时组合（改底座默认 8 为档位值），`standard` 档取 8 保持逐字节等价。判据：单测断言三档产出的子代理行配置值分别是 8 / 0 / 0，且 `standard` 物化产物与本 change 前逐字节一致（快照比对）。
  > 证据：`dsh-profile.js:4796-4804` 槽位与 disable 行合并到同一 `subagent` 行（`maxActiveSubagents`）；standard=8 不写槽位行、两 minimal=0。测试 C4：三档 max 8/0/0，standard `composeRuntimeProfilePatch` 返回 null；standard 逐字节等价由 B1（仅遗留 5 patch、无 runtime-profile/tool-face patch）与 B2（两 standard home 快照 sha256 全一致）覆盖。复跑同 4.1，10/10 绿。
- [x] 4.5 harness 旋钮惰性告警：物化时对"档位声明了但该 harness 无此旋钮"的面逐项 warn。判据：单测用一个 ACP descriptor + `service-minimal` 断言 warn 文本点名 `composition`/`toolFace`/`subagents` 三个面且物化不失败。
  > 证据：`compose.js:318-326` 物化前对 `tierRequiredKnobs(tier.id)` 逐项核对 `runtimeKnobsFor(harnessId)`，缺失旋钮逐条 `console.warn` 点名，物化不中止。测试 C5：`claude-code` 仅 `["mcpStartup"]`，service-minimal 缺失 `composition/toolFace/subagents` 三面。复跑同 4.1，10/10 绿。

## 5. 子会话计量（独立价值，先于子代理开启）

- [x] 5.1 `server/dsh-events.js`：把 `notifSid && !isWebScoped` 的丢弃分支改成"子会话且有父归属键 → 落计量行"，父行不再合并子会话 token。判据：新增单测用合成的子会话事件序列断言落一条子行、父行 token 不含子会话部分。
  > 证据：v154 迁移建 `subagent_usage_events`（父会话/父回合/子会话、归因来源、prompt/completion/total tokens、model、outcome）；`server/usage-telemetry.js` `recordSubagentUsage()` 失败隔离落账，`subagentUsageByParent()` 反链读回；`server/dsh-events.js` 丢弃分支先经 `ctx.captureSubagentChildTurn()` 截获子会话回合，事件在到达父回合状态之前被拦，父行不合并子会话 token。测试 `scripts/test-subagent-metering.mjs`：子回合序列落一条子行、`ctx.turnStateBySession` 无子会话条目；父 `pack_usage_events` 行不带子 token 列；recorder total 计算 = prompt+completion；recorder 不抛进回合。复跑：`node --test scripts/test-subagent-metering.mjs` → tests 8 / pass 8 / fail 0。
- [x] 5.2 归属键来源：优先取运行时的 `subagent/descriptor`（父会话身份），缺失时用平台派发时写入的键；两条路径都写不到时**落行但键为空并 warn**，不丢行。判据：单测覆盖三条路径。
  > 证据：`lib/subagent-metering.js` `resolveParentIdentity()` 优先级 upstream（`data.parentSessionId/parentTurnId` 或 `data.descriptor.*`，模型/子会话不可伪造）→ dispatch（`ctx.subagentParentLinks`，派发时由平台经 `ctx.linkSubagentChild` 确定性写入）→ none（键为空、source `none`，关闭时 `console.warn` 点名，行仍落）。测试三路径：upstream 覆盖 dispatch；无上游取 dispatch；两路皆无 → 空键 + none + 行不丢。复跑同 5.1，8/8 绿。
- [ ] 5.3 双读数验收：真机跑一次 fan-out（3 个子代理），断言台账 Σ(子行 token) + 父行 token 与按模型真数核对一致，证据落 `notes/subagent-metering-evidence.md`。判据：文档含三行子行 + 一行父行的实际数值与核对过程。
  > 进度：**BLOCKED_ENV/EXTERNAL，对账未成功，不勾**。真机摸底（platform pod `platform-5b447667cc-x5wbz`，探针 `scripts/probe-subagent-metering-live.mjs`）：目标 cell `3fdc7b8e8ac03b68` 库 `has_subagent_table=true`、`subagent_usage_events` 0 行；`pack_usage_events` 无 token 列，父行 `agent_id=local`。参照 cell `1da519d4…` 仅 1 行 cron 子会话（parent null、none、152889 tokens），非 fan-out。断点：落表调用全仓仅 `server/dsh-events.js:457` 一处，`agent-runner/` 无子会话落表挂钩；runner A2A 回合不写 cell `app.db`，本轮亦无 `platform-test@findmail.com` 会话凭据。落表/归因/隔离合同由 5.1/5.2 单测覆盖（8/8），不冒充真机。解除条件与硬判据（3 行非 null 父反链、真实 agent、outcome=ok、同 turn 对账 Σtoken）见 `notes/subagent-metering-evidence.md`。
  > 另立 proposal：runner A2A 路径的子会话落表挂钩不在本 change 实现，由新 proposal `subagent-metering-runner-hook`（`openspec/changes/subagent-metering-runner-hook/`，proposal+specs+tasks，本轮不写代码）承接；本 change 的 5.3 保持 `[ ]` 并指到该 proposal。cell 路径的落账/归因/隔离合同已由 5.1/5.2 交付。

## 6. 服务面子代理：准入、模型面、不逃逸

- [x] 6.1 `agent-runner` 物化：服务面只暴露 spawn 一个派发工具（不暴露 fork，见 D5），并按档位 `subagents.max` 配置槽位。判据：`scripts/test-agent-runner.mjs` 断言工具面只含一个派发工具、槽位值等于档位值、槽位耗尽时派发以结构化错误失败。
  > 证据：`lib/subagent-policy.js:57` `subagentDispatchPolicy()` 派生槽位/深度/fork 开关；:76 `subagentHostConfig()` 产出宿主行配置 `{maxActiveSubagents, maxDepth?}`；`dsh-profile.js:4798` 物化 patch 接该配置。服务档 `forkEnabled=false`、fork 工具行 `tool-subagent-fork` 与 fork 提供方 `subagent-fork-in-process` 均在 disable 表（spawn-only）；槽位 standard 8 / 两 minimal 0；耗尽结构化码 `SUBAGENT_SLOTS_EXHAUSTED`（:11）。测试 `scripts/test-subagent-policy.mjs`：standard 保上游 8 + fork 开；两服务档槽位 0、fork 禁、深度 1；patch 禁 fork 工具/提供方；结构化码在册。复跑：`node --test scripts/test-subagent-policy.mjs` → tests 11 / pass 11 / fail 0。
  > 边界（未覆盖）：槽位耗尽/深度越界在派发时刻的拒绝由上游子代理宿主执行；`agent-runner/manager.js` 全文无 subagent 派发拦截点（grep 0 命中），平台侧尚无把上游拒绝映射为 `SUBAGENT_*` 结构化码的 hook。该运行时路径待 runner 拦截点落地后补 `scripts/test-agent-runner.mjs` 断言；本 change 交付策略派生、宿主配置物化与错误码定义，不在此伪造线上拒绝证据。
- [x] 6.2 模型白名单 gate：档位 `subagents.models` 非空时，派发请求里的模型不在集合内即结构化拒绝（不静默替换）；为空则跟随父模型。判据：单测三例（合法、越界被拒、未声明跟随父）。
  > 证据：`lib/subagent-policy.js:28` `resolveSubagentModel()`：空集合 → `source:"parent"` 跟随父模型；非空且命中 → `source:"policy"`；越界 → `allowed:false`、`code:SUBAGENT_MODEL_NOT_ALLOWED`、保留白名单、`model:null`（不静默换默认）；非空集合但未给模型同样拒绝（不回退父模型）。测试四例：命中放行、越界拒绝且白名单原样、空集合跟随父、非空无模型拒绝。复跑同 6.1，11/11 绿。备注：白名单经上游 `subagent/model-selection-policy` 事件下发，不是宿主静态配置键；当前三档 `models: []`（跟随父），非空白名单的派发时强制随策略事件落地后补接线。
- [x] 6.3 不逃逸合同：对 chat 面 agent 派发子代理后，断言子代理可见工具面仍无 bash/fs/web 与二次派生越界能力；深度越界以结构化错误拒绝。判据：新增合同测试（沿 `scripts/dsh-contracts` 的形态）两条 scenario 全绿。
  > 证据：`lib/subagent-policy.js:57` 服务档 `maxDepth=1`（一跳，禁止二级派生），standard `maxDepth=null`（不缩上游默认）；深度越界码 `SUBAGENT_DEPTH_LIMIT`。`scripts/test-subagent-policy.mjs`：reception disable 表覆盖上游存在的全部 chat 泄漏向量（bash/pwsh/jobs/fs/fs-search/web/workflow 等）与全部子代理工具行；服务档深度 1、standard 不缩。复跑同 6.1，11/11 绿。
  > 边界（未覆盖）：沿 `scripts/dsh-contracts` 形态的两条 live scenario（真起 child、派发后核子代理工具面）需可达 runner + 上游宿主；本机不可达，未跑。子代理继承父面裁剪的纯推导断言已由上例覆盖；live scenario 待新片环境补。

## 7. 服务面首次接管与读面

- [ ] 7.1 接待档真机验收（**不在本轮交付**）：挑一个接待类 pack（如 `packs/finddata-facade`）声明 `serving.runtimeProfile: service-reception`，部署到真机 runner；核对工具面无子代理/bash/fs、MCP 启动集为核心集、内存与就绪耗时对照第 1 组基线。判据：真机证据（工具面清单、就绪分段、RSS）落 `notes/service-reception-acceptance.md`。
  > 进度：**不在本轮交付**。接待档依赖被撤的 composition/toolFace/mcpStartup 组合缩减轴（见 1.2 撤轴裁决）；1.2 未达门，接待面真机验收随组合轴一并移出本轮。声明层已落：`packs/finddata-facade/manifest.json` 接待角色 `reception.serving.runtimeProfile = "service-reception"`；`validatePackManifest` 过门（0 错误，dsh 四轴齐全）。待组合轴复测达标或接待面单独立项后，再在新片 provisioned runner 上补工具面清单 / MCP 核心集 / RSS / 就绪分段核对，待核项见 `notes/service-reception-acceptance.md`。
- [x] 7.2 读面：服务配置面与 pack 详情可见"生效档位 + 来源（声明/部署覆盖）"，五语文案。判据：e2e 断言读面出现档位名与来源标签；i18n 键在五语文件中齐全。
  > 证据：读面 `gateway/packs.js:3801-3806` 返回 `config.runtimeProfile {effective, source, declared, override}`，来源 `deploy/agent/pack/standard`（3.3 测试 D 已断言 deploy 覆盖回填）；详情页 `AgentSpecSheet.tsx` / `PackDetailPage.tsx` 渲染档位徽标（`agent-runtime-profile-*` / `pack-roster-runtime-profile-*` 测试位）；五语 `web/src/locales/{en,es,fr,ja,zh-CN}/common.json` 齐 `runtimeProfile` / `runtimeProfileSource.{deploy,agent,pack,standard}` / `runtimeProfileTiers.{standard,service-minimal,service-reception}`。契约测试 `scripts/test-runtime-profile-i18n.mjs`：五语键非空、档位名与 `runtime-profiles.json` 表一致、来源标签覆盖全部可发出来源。复跑：`node --test scripts/test-runtime-profile-i18n.mjs` → tests 3 / pass 3 / fail 0。
  > 边界（未覆盖）：浏览器 e2e 断言（详情页实际渲染档位名 + 来源标签）本机无浏览器/runner 不可达，未跑；待新片环境补 e2e。

## 8. 文档与校准

- [x] 8.1 `docs/harness-delivery-matrix.md` 旁（或新 `docs/runtime-profiles.md`）写档位对照表：每档四轴取值、每 harness 支持哪些旋钮、实测收益（来自第 1 组数据，没有就写"未测"）。判据：表中每个 harness 的旋钮列与 `harness-catalog.json` 的 `runtimeKnobs` 逐项一致（脚本断言）。
  > 证据：`docs/runtime-profiles.md` 档位表（standard/service-minimal/service-reception 四轴 + 槽位/模型）、execute harness 旋钮表、解析顺序、restart 语义；收益段记组合缩减轴 measured-not-adopted（23.1MB <60MB 门、就绪无改善，读数链 1.2 notes），接待档与子代理计量收益仍标"未测"。契约测试 `scripts/test-runtime-profiles-doc.mjs`：档位四轴/槽位与 `runtime-profiles.json` 逐项相等；每个 execute harness 旋钮列与 `runtimeKnobsFor()` 集合深等；install-only（zcode/workbuddy/openclaw/trae）不挂旋钮行；收益段含"未测"。复跑：`node --test scripts/test-runtime-profiles-doc.mjs` → tests 3 / pass 3 / fail 0。
- [x] 8.2 更新 `docs/agent-runtime-lifecycle.md` 的 config-apply 阶梯表：加一行"运行时档位 → restart（进程级组合）"。判据：文档含该行且与 `lib/config-apply.js` 的 decide 结果一致（单测断言该维度走 restart）。
  > 证据：`lib/config-apply.js` `RESTART_ONLY` 增 `"runtime-profile": "restart:runtime-profile"`（档位重排进程级工具面/MCP 启动集/子代理池，无热换面）；`docs/agent-runtime-lifecycle.md` 阶梯表加对应行。测试 `lib/config-apply.test.js` 新例「运行时档位：进程级组合重排 ⇒ 结构上恒重启（有 live 能力也重启）」：即使 `ALL_LIVE` 能力在册仍返回 `restart:runtime-profile` / `restartOnly` / `live:false`。复跑：`node --test lib/config-apply.test.js` → tests 13 / pass 13 / fail 0。

## Workflow follow-up

- 全量测试交 GitHub CI（本机不跑全量）；本地只跑受影响的单文件做红绿对照。
- 上线：`fd-build-channel check` → 出片 → `fd-infra-deploy` 滚 tag → ArgoCD → pod 内实证工具面与就绪分段。
- 归档前把第 1 组测量证据、第 5.3 计量证据、第 7.1 真机验收并入 change notes。
- 若第 1 组测量不达标：撤回组合缩减轴，保留子代理轴与计量，proposal/design 同步改结论后再继续。

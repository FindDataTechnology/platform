# Proposal

## Why

平台自 2026-09-29 起把整个 dsh 依赖面锁在 **0.2.0-rc.2**。上游 `latest` 现在是 **0.2.2-rc.5**（2026-11-18），中间 0.2.1 与 0.2.2 两条线都已出齐 rc（0.2.1-rc.5 = 10-30，0.2.2-rc.5 = 11-18），alpha 已到 0.2.3-alpha.2。ADR-0007 的节奏是「每 3-4 周跳到当时最新绿 rc」，我们已经 **7 周 / 2 个次代**没动；ADR-0007 同时记明「囤着等被迫时大跳 = 等价一次小迁移，且跳跃距离只增不减」。同期三个已归档 change（`add-browser-use-lane`、`add-dsh-plugin-supply`、`add-dsh-contracts`）都把「跟随」挂在一张从未创建的变更单名下（`port-dsh-0.2.1`），因此这条线今天既超期又没有承接者。

现在跟还有两个额外理由，都是这次读上游确认的事实：0.2.2 仍保持**统一代精确钉版、零 peerDependencies**（`dsh-base@0.2.2-rc.5` 的全部依赖是 `0.2.2-rc.5` 精确钉版），ADR-0023 的矩阵纪律不需要为 peer 时代重写；`dsh-base` 仍以 `cordis.patch.yml` 为 base patch 层、`dsh-persona` / `dsh-agent-preset-registry` 仍在，所以这次是**移植**而不是重建组合层。

已知的硬阻力也是事实，不是猜测：2026-10-15（0.2.1-alpha.3）与 2026-10-27（0.2.1-rc.4）两次实跑合同都是 **8/17**，同一失败签名——platform profile 的会话组合不装配（回合正常 running→idle 但从不触 LLM），根因是 preset 组合层的内部重写（`livePresetMounts`/`standingMountFor` 被有意移除）。**这两个数字必须在 0.2.2-rc.5 上重新测**，本次变更的第一件事就是测它，而不是假设它还成立。

## What Changes

- **矩阵意图条目从 0.2.0-rc.2 跳到 0.2.2-rc.5，一次跳两代**（0.2.1 与 0.2.2 之间的中间版本不逐个跟）。lock 由 `npm ci` 重新冻结，绝不手编。
- **候选树先行，合同全绿才翻钉版**：先用新 manifest 造候选安装树，对候选树跑全部合同（①-⑱）。**这份逐条报告是本变更的准入证据**；某条合同红但归因清楚（内部 API/组合语义有意变更）时走既有归因流程，不自动等于不能跟。
- **组合层移植**：`standard.agent.cordis.yml`、`cordis.patch.yml`、`platform-preset-bridge.js` 对齐 0.2.2 的 preset 装配语义。这是合同的共同解，也是本变更的工程主体。
- **预设挂载合同去内部 API 化**：现行 `dsh-runtime-bridge` 把一个内部方法名（`agentPresets.mount(agentCtx, id)`）写进了合同，且点名了一个已经不存在的包名（`@deepseek-ai/dsh-agent-presets`）。跳代把这条改成**行为合同**：所选 preset 在发布前组合进会话、坏 preset 在发布前失败、`presets/list` 可答——不再钉实现符号。
- **合同文字去版本化**：`dsh-contracts` 里把「0.2.0-rc.2」写死的那条 ⑨b 场景改成「当前冻结矩阵」，并新增一条：跳代若改变了某合同所钉的上游面，合同 SHALL 被**重新表达**并在报告附录保留旧签名，SHALL NOT 静默退役。
- **剪枝名单随版复议**：0.2.2 新增的包（CUA、官方 bundles、terminal、session-search、worktree、推荐等）逐一判「profile 是否加载」，不加载的大件进 `prune.json`。剪枝纪律不变：名单变更与 manifest 变更同评审轨迹，不手编 lock。
- **⑨b 判定记录**：⑨b（跨会话回合收尾交错）的 advisory 结果本次必须记录。它绿 = 可另立变更翻转 `turn-dispatch` 默认策略；它红 = `queue` 策略即终态。**本变更不翻转策略**。

**非目标（明确写下，避免被当遗漏）**

- **不借上游产品面功能**：Computer Use、常驻终端、官方连接器、插件市场、个性化推荐、LiveShare、代码审阅页的引入是**另一个变更**（`adopt-dsh-runtime-surface`）。本变更只负责「把地基换到新代并且合同全绿」。
- **不翻转 `turn-dispatch` 并发策略**，即使 ⑨b 变绿——那需要自己的证据链与回滚面。
- **不改 WS/事件词表、不改租户边界、不加新依赖**。
- **不追 alpha 线**（0.2.3-alpha.*）：只跟 `latest` 的 rc。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `dsh-contracts`: ⑨b 场景去版本化（不再写死 0.2.0-rc.2）；新增「跳代时合同必须重新表达、旧签名留档，不得静默退役」的要求。
- `dsh-version-matrix`: 启动期安装树一致性硬门新增 **optional 缺席**级别——0.2.2 的 lock 含 npm 不保证安装的 optional 依赖（sharp/emnapi 的 wasm32 变体），现行硬门把它们算作漂移并拒绝启动（实测：剪枝后的出货树直接 fail）；新增级别把「剪枝缺席」「optional 缺席」「真漂移」三者分开标记，只对最后一种拒启。
- `dsh-runtime-bridge`: 「生成 profile 组合 preset 名册与桥」与「桥在会话发布前挂载所选 preset」两条改造为不依赖上游内部符号与已消失包名的行为合同；调用面随 0.2.2 的装配语义重述。

## Impact

- **依赖**：`dsh-matrix/package.json` + `package-lock.json`（意图条目与冻结闭包）、`dsh-matrix/prune.json`、根 `package.json` 与 `dsh-profile-template/package.json` 的九行直接 import 包随代更新。
- **代码（全部在适配层名单内）**：`dsh-bridge.js`、`dsh-profile.js`、`dsh-profile-template/*`、`agent-runner/*`、`scripts/lib/dsh-contracts/*`。
- **规格**：`dsh-contracts`、`dsh-runtime-bridge` 两份 delta。
- **已知受影响面（跟随后必须复核）**：工具失败结构化（错误名/错误码改名）、subagent 具名 provider 注册表、`list_agents` 返回结构、会话恢复的 `permissionMode`、系统提示词按来源增量更新与 SDK 时区、MCP 动态注册/摘除与 patch HMR。其中后两项与在途变更 `runtime-config-hot-apply` 的任务 0 直接相关——那条任务的门是「钉住的矩阵是否回答 restart-required」，本变更落定后该门需要重跑一次再决定它那一半是否解锁。
- **部署**：镜像重建 + 桌面 predist；无新增服务、无新增端口。
- **历史挂账承接**：本变更即三处归档 change 引用的 `port-dsh-0.2.1` 的承接者；目标代从 0.2.1 抬到 0.2.2-rc.5（0.2.1 已被 `latest` 取代，沿用它命名会指向一个不会落地的代）。

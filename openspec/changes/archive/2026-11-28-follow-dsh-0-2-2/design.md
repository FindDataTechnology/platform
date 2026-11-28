# Design

## Context

见 proposal.md · Why。这里只列决策所需现状：

- 现役矩阵钉 `0.2.0-rc.2`；`dsh-matrix/` 是唯一版本源（manifest 意图行 + 冻结 lock + prune 名单），镜像与桌面 predist 都从它装。
- 组合面在平台侧只有三个文件：`standard.agent.cordis.yml`（45 行）、`cordis.patch.yml`（6 行，只 insert `sdk-jsonrpc-server`）、`platform-preset-bridge.js`（子类化 SDK server，initialize 收 `agentPreset`、`presets/list`、发布前挂载）。
- 合同套件 18 条（①-⑱，含 ⑨b advisory），`npm run dsh:contracts -- --tree <安装根>` 可对任意候选树跑，dummy LLM，不烧 token，隔离临时 `DSH_HOME`。
- 两次历史测量（2026-10-15 alpha.3、2026-10-27 rc.4）都是 **8/17 同签名**：boot/闭包/裁剪/ACP/sidecar 稳，**组合面不装配**（回合 running→idle 但从不触 LLM），另 `ctx.subagents.start` → `startActivation` 改名。
- 0.2.2-rc.5 事实（本次核实，不是转述）：`dsh` 与 `dsh-base` 零 peerDependencies、全家族精确钉 `0.2.2-rc.5`；`dsh-base` 仍是 99 行 `cordis.patch.yml` 的 base patch 层，仍保留 `dsh-persona` 与 `personaPrefix`；`dsh-agent-preset`（"Declare an Agent capability composition in Cordis YAML"）与 `dsh-agent-preset-registry`（"Declarative Agent preset registry…"）都在；meta 包直接依赖包数 82 → 91。

## Goals / Non-Goals

**Goals（设计层）**
- 把「跟哪一代」变成一次可复算的决定：候选树 → 逐条合同报告 → 才翻钉版。
- 让组合面的挂载合同不再依赖上游内部方法名，使下一次跟随的失败点从「静默不装配」变成「发布前显式报错」。
- 让剪枝名单随代复核有固定动作，而不是每次凭印象。

**Non-Goals（设计层）**
- 不设计「上游没有就自研」的替代挂载机制；若候选代确实没有可用挂载面，本次结论就是**不跟**并记录归因，而不是造一个新适配层。
- 不设计功能借用（CUA/终端/连接器/市场）——见 `adopt-dsh-runtime-surface`。
- 不设计 `turn-dispatch` 策略翻转。

## Decisions

**D1 · 目标代 = `0.2.2-rc.5`（当日 `latest`），跳过 0.2.1-rc.5，不碰 0.2.3-alpha。**
理由：ADR-0007 的规则是「最新绿 rc」，0.2.1 已被 0.2.2 覆盖；alpha 线按纪律不跟。代价是一次跨两代，但两代之间的组合层重写本来就是同一件事（0.2.1 那两次 8/17 的失败签名在 0.2.2 上必须重测，不会因为中间少跟一代而变多）。替代方案「先跟 0.2.1-rc.5 再跟 0.2.2」被否：同样的组合层移植做两遍，且 0.2.1 已不是 latest。

**D2 · 证据先于翻钉：候选树在仓库外造，报告先于 manifest 提交。**
`dsh-matrix` 的 manifest/lock 在候选阶段不动。做法是在仓库外（临时目录）用新代写一份平行 manifest + `npm ci`，用 `--tree` 指向它跑合同；报告结论确定后才提交 `dsh-matrix` 的变更。这样「翻钉后再回滚」这种状态不会出现，也满足 `dsh-contracts` 新增的准入要求（报告先于翻钉）。
替代方案「先提交 manifest 再 CI 跑」被否：CI 失败时仓库已经指向一个装不起来的代，且 PR 里没有先验证据。

**D3 · 组合层移植以「读钉住树的导出面」为准，不以文档或 release notes 为准。**
挂载语义的真相只在实际安装的包里（`dsh-agent-preset-registry` 的编译产物/类型、`dsh-base` 的 99 行 patch、`dsh/templates` 的 shipped preset 目录结构）。动作顺序：先读树 → 写出挂载调用的最小探针 → 再改 `platform-preset-bridge.js`。
替代方案「按 0.2.0 的 `mount(agentCtx,id)` 猜一个同名替代」被否：0.2.1 的重写正是删掉了这类名字，猜的成本是一次完整的错移植。

**D4 · 合同重新表达，不退役。**
已知需要重述的是 ⑫（subagent 具名 provider 注册表 / `startActivation` / 槽位拒绝码）、⑯（`preset/set` 泊靠与会话头记名）、⑮（流通道帧词表，若 0.2.2 改了 chunk 家族）。重述规则：断言外部可观察行为（派发成功/拒绝码/谁的系统提示词含什么/帧到达谁），内部符号只出现在「如何发现」的注释里，不进断言。旧签名与差异进报告附录。
替代方案「让合同按版本分支（if 0.0.x then）」被否：版本分支会随时间腐烂成一张没人敢删的表；合同应断言行为，版本差异留给报告附录。

**D5 · 剪枝名单按「base 99 行是否引用」复议，新增重包逐个判。**
0.2.2 新增的 `dsh-cua-bundle`（Computer Use，macOS 二进制）、`dsh-official-bundles`、`terminal`、`session-search`、`tool-worktree`、`personalized-recommendations` 等逐一核 profile 引用；不加载且体积可观者进 `prune.json`，与 manifest 同评审轨迹。历史两刀（libreoffice-kit 平台二进制、dsh-web-*/client-ui-*）继续复核是否仍零引用。
替代方案「照抄旧名单」被否：0.2.2 的 base 行数已从 95 → 99，旧结论不作数。

**D6 · ⑨b 只记录，不据以改策略。**
⑨b 绿是翻转 `turn-dispatch` 的必要证据，不是充分证据——并发策略还牵涉每 pod 在途回合纪律与计费口径。本次只在报告与 change 记录里落判定。
替代方案「绿就顺手翻转」被否：把一次版本跟随和一次并发策略变更绑在一起，回滚面会混。

**D7 · 与在途 `runtime-config-hot-apply` 的边界：不合并，只交接一次重测。**
那条变更的 MCP 半场挂在「钉住矩阵是否回答 `restart-required`」的探针门上。本次翻钉后该门的前提变了，因此本次交付的一条任务是**把探针重跑并把结果交给那条变更**，不改它的任务清单，也不借机实现它的 live 面。
替代方案「合并两个变更」被否：一个跟版、一个改运行时应用策略，失败归因与回滚粒度不同。

## Risks / Trade-offs

- [组合层在 0.2.2 上仍不可移植（三段式重写未回退）] → D2 的候选报告会直接给出答案；红就**不翻钉**，把逐条报告与归因写进 change 存档，等下一代 rc 再测。这是有意的「不跟」路径，不是失败。
- [合同重述把真实破坏改写掉了（绿得可疑）] → 每条重述合同必须同时保留一条负例场景（旧签名下必红的那条），并在报告附录写明旧/新断言差异；评审时逐条看差异而不是看总数。
- [剪枝剪掉承重包，pod 内晚期 ERR_MODULE_NOT_FOUND] → 剪枝后必须过合同②（闭包可解析）与 boot 握手；启动期安装树一致性硬门仍在，名单外偏差拒启。
- [跨两代一次跳，回归面大，单次验收覆盖不到] → 验收以「真会话」为准（组合层历史的教训是回合正常结束但从不触 LLM），至少覆盖：一次真实模型回合、一次 preset 切换、一次 MCP 增删、一次 pod 双成员共宿。
- [桌面树与镜像树再次分叉] → predist 从矩阵单源安装的既有纪律不变，翻钉后跑一次 `verify-bundle` 断言两棵树逐包同代。

## Migration Plan

1. 候选报告全绿 → 提交 `dsh-matrix`（manifest 意图行 + 重生成的 lock + prune 复议）与根 `package.json` 九行、`dsh-profile-template/package.json`。
2. 组合层移植与合同重述作为同一 PR 序列提交（适配层名单内文件）。
3. 镜像重建 → 容器内对 `/opt/dsh` 跑合同 + `/api/config` 探活；桌面 `predist` 后跑 `verify-bundle`。
4. 滚 tag 上线（`fd-infra-deploy` 单点改），按既有出片通道。
5. **回滚**：矩阵 manifest/lock 与代码一起回退到上一个 tag（dsh 树与 profile 是一体的，不能只回退其中一半）；会话数据不做迁移（0.2.2 不改 JSONL 日志格式，其 SQLite 后端是可选且默认关）。

## Open Questions

- 0.2.2 是否仍以「`dsh --profile <name> --patch <files>`」为唯一启动形态（HMR 的 patch 热生效是否改变我们对 `--patch` 的使用方式）——由 D3 的读树动作回答，不改变本变更的规格与任务分解。
- 桌面 `predist` 的剪枝在某条 `file:` 依赖（`@platform/supply-probe-bundle`）上是否仍与镜像同形——跑一次 `verify-bundle` 即知，失败也只是剪枝名单条目调整。

# Proposal

## Why

谦面功能集（pack）今天只能把 **skills + MCP 引用** 装进用户的 harness。而一个「预设套件」的完整愿景是一个人整套 AI 工作方式——还包括 instructions（CLAUDE.md/AGENTS.md 里的行为指令）、slash commands、rules、subagents。参考 `yetone/magpie`（45k stars，把 ~100 个 harness 统一到一个配置面）：它的 `library` 模型有 10 类模块，写入 100 个 harness，「只收回自己写过的」靠一本 `Applied` 台账。我们现在两格对十格，而且**没有台账**——`facet/cli/facet.js` 只记 `{packId,target,version}`，不记「往哪个文件写了哪些字节」，于是 `uninstall`/`update` 无法安全撤回自己写的文件（今天 facet CLI 连 `uninstall` 子命令都没有）。这个缺口不补，往同一个 harness 文件越写越多却收不回，第二步无从谈起。

同一时刻永忆（`fd-memory`）已经在做对这件事：`deliver.ts` 用 `<!-- yongyi:memory:begin -->` 托管区块、幂等、区块外逐字节不动、可断开。**同一个机器、同一批受管文件、两套私有记法**——必须合成一本台账，否则第二个写面会把第一本的记录冲掉。

## What Changes

- **Applied 台账（前置，先做）**：新增一本 `applied.json`，每条记录 `{harness, kind, path, hash, marker, packId, version}`——**「我们往哪个文件的哪一段写了哪些字节」**，而不是「装了什么包」。单写者（filelock）、原子写、变更前备份到底账旁。`facet install`、`facet update`、`fd-memory deliver` 三个写面共用这一本；任何一方撤回只删自己记录过的字节，非自己写的部分逐字节不动。新增 `facet uninstall` 子命令走台账撤回。
- **四类纯声明模块**：pack manifest 新增可选 `instructions[]` / `commands[]` / `rules[]` / `subagents[]`；`lib/harness-catalog.json` 的 `install` facet 从 `{skillsDir, mcpFile, mcpShape}` 扩到含 `commandsDir` / `rulesDir` / `subagentsDir` / `instructionsFile`（缺省即不支持该模块，honest-degrade）；`facet install` 按 catalog 落点写入，全部走托管区块 + 台账。**纯声明，无执行风险**：写进去的是指令文本、prompt、对已有 skill/MCP 的引用，不引入任何可执行命令或凭据。
- **安全边界成一等 spec 规则**：`hooks` 与 `envVars` **不进市场 pack**——一个第三方 pack 装配 `hooks` 即在订阅者机器上跑任意 shell，`envVars` 即可写凭据进 agent 环境。magpie 敢做是因为单机单人；谦面是多人市场，此层不得默认入 pack。写成一条带理由的约束，防止将来「对标 magpie」顺手抄进 R4 边界。

## Capabilities

### New Capabilities

- `harness-library-applied-ledger`: 跨写面共用的「写过什么字节」台账——记录形状、单写者纪律、撤回只删自有字节、三写面（facet skills / facet 模块 / 永忆区块）合流不互冲、崩溃半途的现象与恢复。
- `harness-library-modules`: pack 可声明的四类纯声明模块（instructions / commands / rules / subagents）——manifest 形状、harness catalog 落点、托管区块写入、逐 harness 能力差异的 honest-degrade、以及 hooks/envVars 的市场排除边界。

### Modified Capabilities

- `facet-editor-cli`: 「Skills install into editor targets」扩为「多类模块按 catalog 落点安装，写入走托管区块并登记台账」；新增 `facet uninstall` 子命令的诚实撤回要求。
- `pack-authoring`: 草稿与 manifest 内容模型新增四类模块的可选集合与其校验规则（纯声明、对已有 skill/MCP 的引用、无命令、环境变量、无凭据）。
- `harness-adapter`: 「Pack content materializes into the target harness's native layout」新增：hosted 执行面的 composition 同样把这四类模块物化到 harness 原生布局，无法映射的模块按既有规则 fail closed / degrade，不得静默丢弃。

## Impact

- **新/改代码**：`paas/lib/applied-ledger.js`（新，零依赖，网关与 CLI 同读）、`facet/cli/facet.js`（install/update 写台账 + 新 `uninstall`）、`paas/lib/harness-catalog.json` + `lib/harness-catalog.js`（install facet 扩字段 + 校验）、`paas/lib/pack-manifest.js`（四类模块校验）、`agent-runner` 的 composition（模块物化）；`fd-memory/src/connect/import/deliver.ts`（改用共享台账；仍保留自己的区块标记）。
- **数据**：无 DB 迁移；新增 `~/.facet/applied.json`（0600）+ 备份目录。
- **安全**：明确不引入 hooks/envVars 到 pack；`applied.json` 落 0600，记录不含凭据明文。
- **兼容**：manifest 四类模块全部可选，缺省即今天行为逐字节不变；catalog 新字段缺省即 today's 两格；不是 breaking change。
- **依赖**：无新增 npm 依赖。
- **顺序**：台账必须先行（第二步写的东西要靠它撤回）；四类模块可分批（先 instructions + rules 这类最低风险的，subagents/commands 次之）。

## Assumptions / Non-Goals

- **非目标**：不改 harness 各自的会话存储（永忆已有红线）；不做 hooks / envVars / plugins 的 pack 表面（plugins 已有 team-plugin 声明，另案）；不做 magpie 式的跨 harness 会话转换（carry-over，另案且大）；不把 14 个 harness 一次全覆盖——catalog 为每个模块按 harness 声明落点，缺省 honest-degrade。
- **命名**：台账文件与模块 kind 名（`instructions`/`commands`/`rules`/`subagents`）沿用 magpie 的词汇，避免再造叫法。

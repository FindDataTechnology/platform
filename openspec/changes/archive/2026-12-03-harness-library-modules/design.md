# Design

动机见 `proposal.md`；行为契约见 `specs/harness-library-applied-ledger`、`specs/harness-library-modules`、`specs/facet-editor-cli`、`specs/pack-authoring`、`specs/harness-adapter`。这里只记实现形状与决定。

## Context

- **参考**：`yetone/magpie`（45k stars）把 ~100 个 harness 统一到一个 `library.json`，10 类模块（instructions / mcpServers / skills / hooks / subagents / commands / rules / envVars / plugins / projects），靠一本 `Applied` 台账「只收回自己写过的字节」。这是本 change 借鉴的形态来源。
- **现状**：
  - `facet/cli/facet.js` 的 `install()` 只写 skills（`writeSkillSnapshot`）与可选 MCP 配置（`writeMcpConfig`），记录仅 `~/.facet/installed.json` 的 `{packId, target, scope, project, version, base, installedAt}` —— **无字节级台账、无 uninstall 子命令**。
  - `lib/harness-catalog.json` 的 `install` facet 只有 `skillsDir / mcpFile / projectMcpFile / mcpShape / marketplace / llmConfig` 六字段，无 commands/rules/subagents/instructions 落点。
  - `lib/pack-manifest.js` 的 manifest 内容模型有 `skills / mcpServers / agents / bots / console / board / monitoring / facade / cluster / plugins / bench / guide`，无四类模块。
  - `fd-memory/src/connect/import/deliver.ts` **已经做对**托管区块（`<!-- yongyi:memory:begin/end -->`、幂等、区块外逐字节不动、`--off` 断开、`outsideIntact` 自证）——是本 change 区块纪律的参照实现，但写的是自己的 `pending`，未与 facet 合流同一本台账。
- **在途依赖**：`unify-harness-capability-domain`（25/31）已在 `lib/harness-catalog.json` 建立 catalog 与 `lib/harness-catalog.js` 加载/校验。本 change 在其上**扩字段**，不另造 catalog，也不与之抢同一个 spec（`harness-catalog` 尚未 sync 进 `openspec/specs/`，故本 change 不列它作 modified capability；catalog 字段扩展落在本 change 的 `harness-library-modules` 需求「harness 按 catalog 声明各模块落点」里表达）。

## Goals / Non-Goals

**Goals**

- 一本 `applied.json` 双写面共用（facet 模块 + 永忆区块），撤回归台账。
- 四类纯声明模块从 manifest → catalog 落点 → facet 写入 → 台账 → 撤回，全链打通。
- 安全边界写进 spec：hooks / envVars 不入市场 pack。

**Non-Goals**

- 不做跨 harness 会话转换（magpie 的 carry-over，另案）。
- 不做 hooks / envVars / plugins 的 pack 表面（plugins 已有 team-plugin 声明，另案）。
- 不一次覆盖 14 个 harness 的四类落点——catalog 按 harness 声明，未声明即 honesty-degrade。
- 不动 harness 会话存储（永忆已有红线）。

## Decisions

### D1 — 台账形状：字节级，不是包级

记录 `{harness, kind, path, hash, marker, packId, version}`，kind ∈ `{skills, instructions, commands, rules, subagents}`。`hash` = 受管区块内容的 sha256（skills 是「该技能目录树的聚合摘要」；区块类是该区块正文的摘要）。`marker` 存区块起止标记串（区块类必填；skills 目录形态可空，改用 path 唯一性）。

**为什么不沿用 installed.json**：它是「更新该拉哪个版本」的订阅账，不是「我写过哪些字节」的撤回账。两者正交，可共存；撤回与更新都以 `applied.json` 为字节真源。

### D2 — 台账是单文件 + filelock + last-good 副本

`~/.facet/applied.json`（0600），写经 `filelock`（跨进程互斥）+ 临时文件 rename。变更前把当前台账复制成 `applied.json.lastgood`；读失败先回退 lastgood，**绝不以空台账覆盖**（空台账会诱使撤回删错）。这与 magpie `meta.json` + `lastgood` 和 fd-memory `journal.json` 同形。

### D3 — 三写面合流：同一本台账、各自区块标记

- facet 技能/模块写面：区块类用 `<!-- facet:<kind>:begin/end -->`；skills 是目录形态（无区块），靠台账 `path` 归属。
- 永忆写面：保留 `<!-- yongyi:memory:begin/end -->`（已经有 spec 钉死，不改）。
- 任何人撤回只按自己的台账记录删自己的区块/目录；两个写面在同一文件写不同区块互不覆盖（区块外逐字节不动是他们各自已实现的纪律）。

**为什么合流**：同机、同批受管文件，两本台账无法回答「这个文件整体是否还有别的写者」。一本台账 + 各自标记是唯一能同时满足「只删自己」与「不冲别人」的形状。

### D4 — catalog 扩字段（落入在途 change 的 catalog）

在 `install` facet 加可选 `commandsDir / rulesDir / subagentsDir / instructionsFile`。缺省 = 该 harness 不支持该模块（honesty-degrade，安装报告如实跳过）。校验器 `validateHarnessCatalog` 扩充：新字段若非空须为合法绝对/`~` 路径串。**这是纯增量字段**，未声明即今天行为。

### D5 — manifest 四类模块的形状

```
instructions: [{ title, content }]                      // 写入 harness 指令文件，托管区块
commands:     [{ name, description, prompt }]           // name 小写字母数字-_
rules:        [{ name, content, paths? }]               // paths: glob[]
subagents:    [{ name, description, prompt, skills?, mcpServers? }]
```
`skills`/`mcpServers` 引用只允许指向同 pack 声明的 skills / 已注册 registry 的 MCP 名，publish 与 install 两处都校验。上限复用 `PACK_LIMITS` 风格（新增 `maxInstructions/maxCommands/maxRules/maxSubagents`，policy ceiling 而非结构上限）。

### D6 — 可执行模块的信任边界

`hooks` / `envVars` 在 manifest 校验里直接拒绝。理由写进 spec（见 `harness-library-modules`）。若将来要支持，只能是自部署/私有 pack 的显式标志或「装时逐条弹确认 + 签名」，另案，不进市场默认面。

### D7 — 写入与撤回的实现缝

- 写：`facet install` 在拿到 catalog 落点后，对每个区块类模块跑「渲染区块 → 定位/替换 → 写 → 记台账」；skills 沿用 `writeSkillSnapshot` 后补一条台账记录。
- 撤：新 `facet uninstall <packRef> --target <t>` 读台账 → 逐条按 `hash` 校验当前内容 → 一致则删、不一致则警告需确认 → 清台账条目。MCP 配置**不删**（共享工具，沿用 pack-installation spec 既有纪律）。

### D8 — hosted 执行面（harness-adapter）的物化

`agent-runner` 的 composition 在已有的「persona/skills/MCP/workspace」物化之后，按同一 catalog 落点物化四类模块；无法映射即 recorded warning（沿用既有 fail-closed/degrade 规则）。dsh 默认路径不变。

## Risks / Trade-offs

- **14 个 harness 的落点逐个失准的风险**：magpie 列了每个 harness 各自 paths（`~/.claude/agents`、`~/.config/opencode/agents`、`~/.gemini/agents` …）；这些路径会随 harness 版本漂移。**缓解**：catalog 声明落点 + 安装时探测存在性，落点不存在即跳到 honesty-degrade 而非写错目录；每个落点由 harness-catalog 的 verified 纪律逐个用真实 turn 验证（复用 `unify-harness-capability-domain` 的验证 rig 思路）。
- **区块格式与 harness 自身写文件冲突**：若某 harness 会重写自己的指令文件，可能抹掉我们的区块。**缓解**：区块类写入只在「harness 读取但不重写」的文件（`CLAUDE.md`/`AGENTS.md` 是用户侧指令文件，harness 不重写）；catalog 落点里对「harness 会重写的文件」不入 instructionsFile。
- **台账与 installed.json 漂移**：两本账可能不一致。**缓解**：`applied.json` 为字节真源，`installed.json` 只做版本更新索引；读数时以 applied 为准，installed 缺失可由 applied 重建。

## Migration

- 无 DB 迁移。首次运行时若无 `applied.json`，从 `installed.json` 尽力回填已知 skills 记录（`hash` 用当前文件内容补算），并在回填结果标 `origin: backfilled`（撤回时仍需内容一致才删）。无法回填的标「来源未知」，撤回时如实报。

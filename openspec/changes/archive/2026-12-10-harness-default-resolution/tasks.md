# Tasks

## 1. 配置 store + 解析（纯函数，先于接入）

- [x] 1.1 `facet/cli/harness-config.mjs`：`harnessConfigPath()`（`FACET_HARNESS_CONFIG` → `<FACET_HOME||~>/.facet/harness.json`）、`loadHarnessConfig()`（容错返回 `{default:null,packs:{},agents:{}}`）、`saveHarnessConfig()`（0600）。形状仿 `key-bindings.mjs`。
- [x] 1.2 `resolveHarness({ packId, agentId, explicit, config })`：序 explicit > agents[pack][agent] > packs[pack] > default > `"dsh"`；返回 `{ name, origin }`（origin ∈ explicit|agent|pack|default|builtin）。纯函数、config 入参注入。
- [x] 1.3 校验：`facet harness set` 写的名字必须在已知集（本地 catalog ∩ acp-local-harnesses 键 ∪ 内建），未知拒绝并列可选。
- [x] 1.4 单测：五层解析各命中一次、explicit 胜过所有层、无配置回落 dsh、来源标注准确、未知名被拒。

## 2. `facet harness` 子命令

- [x] 2.1 `facet/cli/facet.js` 加 `harness` 子命令：`set-default <name>`、`set --pack <id> [--agent <id>] <name>`、`unset [--pack <id> [--agent <id>]] [--default]`、`list`（打印三层的有效值 + 来源）。
- [x] 2.2 并入 USAGE help 文案（`facet harness` 一行）；完整 COMMANDS 表归一待 `facet-cli-machine-surface` 落地后并入。
- [x] 2.3 单测/冒烟：set-default 后 `list` 读到；set pack/agent 后 `list` 显示正确来源；unset 回到上层。

## 3. chat 接入解析

- [x] 3.1 `facet/cli/facet.js` 的 chat 入场：`harness` 由常量改为 `resolveHarness({ packId, agentId: opts.agent, explicit: opts.harness, config: loadHarnessConfig() }).name`。
- [x] 3.2 `resolveAcpAgent({ cwd, harness })`：按 harness 名取 `localAcpSpawnSpec(harness)` 的 spec；`FACET_ACP_BIN` 仍最高；claude 只是 `harness==="claude"` 的候选之一；未登记名 → 明确报"该 harness 无本地 ACP spec"+安装指引，不回落 claude。
- [x] 3.3 `acpAgentMissingMessage` 按 harness 名分派提示文本（不再默认 claude）。
- [x] 3.4 单测：无配置 chat 仍走 dsh（回归）；设 default=doubao 后 chat 解析出 doubao；显式 `--harness acp` 仍最高。

## 4. tide 派发接入（修 facade runner 旁路）

- [x] 4.1 `scripts/tide-run-backlog.mjs` 的 `facetChatRunner`：把 `facet chat --harness acp` 改为用解析出的 harness（`--harness <resolved>` 或 `--acp-bin`），使 `--runner facet --harness doubao` 真用豆包。
- [x] 4.2 解析用 `resolveHarness({ explicit: harnessArg, packId: task.packId, agentId: task.agent, config })`；`--runner acp` 路径不变（已认 `--harness`）。
- [x] 4.3 真机：`facet chat --harness doubao --pack …` 真跑一轮（`turn ok · harness doubao · stop end_turn`），进程是 `doubao acp serve`（真豆包 ACP，非 claude-agent-acp）；`--harness claude` 同样真跑出 `harness claude`。解析链（config default→doubao、explicit→claude）dry-run + 真机双重证。

## 5. 收口

- [x] 5.1 `openspec validate harness-default-resolution --strict` 通过。
- [x] 5.2 design 风险条落 notes：无配置零回归（builtin dsh）、名字校验防死配置、agent 级用 id 不用 display name。
- [x] 5.3 与 serving 层 `serving.harness`/`harnesses` 对齐说明落 notes（CLI 侧读同一语义，不造第二套）。

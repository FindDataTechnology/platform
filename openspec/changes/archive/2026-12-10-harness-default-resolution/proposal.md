# Proposal

## Why

harness 是"用哪个 AI CLI 跑这一轮"，可它在**执行面**几乎都是写死的：

- **`facet chat`**：默认 harness 是**硬编码常量** `CHAT_DEFAULT_HARNESS = "dsh"`（`facet/cli/facet.js:3144`）；`--harness acp` 时 `resolveAcpAgent` 又**硬编码去探 `"claude"`**（`facet/cli/facet.js:3713` 起：FACET_ACP_BIN → 本地 catalog 的 claude 记录 → PATH 上的 claude-code-acp/claude-agent-acp）。用户本机装了豆包/千问/opencode 等其他 ACP agent，`facet chat` 也只会用 claude。
- **`tide` 派发**：`tide-run-backlog --runner facet`（默认 runner）里 `facetChatRunner` 固定拼 `facet chat --harness acp`（`scripts/tide-run-backlog.mjs:219`），**`--harness` 被静默旁路**——只有 `--runner acp` 才认 `--harness`。用户在 `--runner facet` 下写 `--harness doubao` 以为在用豆包，实际仍是 claude（2026-12-09 实撞）。

后果：claude 在中国等地区普及率低、很多任务也不是最优选择，但平台**没有一层能配"默认用谁"**，更没有"这个 agent/pack 用谁"的层级——只有一个 `--harness` 命令行开关，且它还在 facet runner 下失效。

serving/cron 层其实**已有** per-role `serving.harness` + 包级 `harnesses` 集 + "task > harness > deployment default" 序（`lib/pack-manifest.js:484`、`server/cron-runner.js:1845`）；真正缺的是 **CLI/chat 与 tide 派发这一侧没有默认值与层级解析**，与 serving 层不对称。

## What Changes

- **新增 `facet harness` 配置面**（`~/.facet/harness.json`，0600，仿 `key-bindings.mjs` 的既有 store 形）：
  - `default`：全局默认 harness（如 `doubao`）；
  - `agents[<packId>][<agentId>]`：**agent 级**覆盖；
  - `packs[<packId>]`：**pack 级**覆盖。
  - `facet harness set-default <name>` / `set --pack <id> [--agent <id>] <name>` / `unset` / `list`。
- **单一解析函数 `resolveHarness({packId, agentId, explicit})`**，序：**显式 `--harness` > agent 级 > pack 级 > 全局 default > 内建 `dsh`**。chat、tide 派发、ACP 二进制解析都走它，消除写死。
- **修 `--runner facet` 旁路**：`facetChatRunner` 收到的 `--harness` 要透传（`facet chat --harness <resolved>` 或 `--acp-bin`），不再固定 `acp`；并在解析链里用上 pack/agent 级配置。
- **`resolveAcpAgent` 去硬编码**：按解析出的 harness 名去 catalog/`acp-local-harnesses` 取对应 agent 二进制（豆包 `doubao acp serve`、千问 `qwen`、opencode 等），claude 只是其中一个候选而非唯一。
- **与 serving 层对齐**：pack 级 `harnesses` 集与 per-role `serving.harness` 已有——本 change 让 CLI 侧读**同一份**声明，不造第二套语义。

## Capabilities

### New Capabilities
- `harness-default-resolution`: 本地 facet 的 harness 选择配置——全局默认、pack 级、agent 级三层 + 显式覆盖的单一解析序；chat/tide/ACP 二进制解析共用。

### Modified Capabilities
（无。`acp-harness-execute-rollout` 在途补 catalog 执行面；本 change 只改**选择**不改**登记**，二者正交。ACP 二进制按名解析的要求并入上面的新能力，不动 23.7K 的 `harness-adapter` 契约 spec 以免整块替换丢 scenario。）

## Impact

- 新增：`facet/cli/harness-config.mjs`（store + `resolveHarness`）、`facet harness` 子命令、单测。
- 修改：`facet/cli/facet.js`（`CHAT_DEFAULT_HARNESS` 常量 → 解析函数；`resolveAcpAgent` 去 claude 硬编码）、`scripts/tide-run-backlog.mjs`（`facetChatRunner` 透传 resolved harness）、`facet/cli/facet.js` help COMMANDS 表。
- 配置：`~/.facet/harness.json`（新，0600）；`FACET_HARNESS_CONFIG` 可改路径。
- 兼容：无配置时行为=今日（default=dsh）；显式 `--harness` 仍最高优先，零回归。

# harness-default-resolution — 实现记录

## 做了什么

harness 选择从"硬编码 dsh + 只探 claude"变成**三层可配 + 单一解析序**：

- **`facet/cli/harness-config.mjs`**（新）：`~/.facet/harness.json`（0600，`FACET_HARNESS_CONFIG` 可改路径），形 `{default, packs:{packId:name}, agents:{packId:{agentId:name}}}`，仿 `key-bindings.mjs`。`resolveHarness({packId,agentId,explicit,config})` 纯函数，序 **explicit > agent > pack > default > dsh**，返回 `{name, origin}`。
- **`facet harness` 子命令**：`set-default <name>` / `set --pack <id> [--agent <id>] <name>` / `unset [--default|--pack <id> [--agent <id>]]` / `list`。`set` 校验名字在 catalog ∪ acp-local-harnesses ∪ 内建，未知名拒绝并列可选。
- **chat 接入**：入场 harness 由 `resolveHarness(...)` 决定（不再 `opts.harness ?? CHAT_DEFAULT_HARNESS`）。`opts.harness` 默认改为 `null`（原为 `"dsh"`，会永远盖住配置——这是实撞的 bug）。
- **`resolveAcpAgent({cwd, harness})` 去 claude 硬编码**：按 harness 名取 `localAcpSpawnSpec(harness)` 的 spec（doubao→`doubao acp serve`、claude→npm adapter），`FACET_ACP_BIN` 仍最高，claude 只是候选之一；未登记名给安装指引不回落。
- **ACP 判定收紧**：只有有本地 ACP spec 的 harness（doubao/claude）+ `acp` 别名走 ACP 线；`claude-code`/`codex` 等安装目标 harness 仍走"装进该 harness"指引，不假装起会话。
- **非 claude 的 ACP 凭证**：doubao/qwen 等用自己的登录，chat 给中性凭证（`source:agent-login`），不再强塞 Claude 的 ANTHROPIC env。
- **tide 派发接入（D5，修旁路）**：`scripts/tide-run-backlog.mjs` 的 `facetChatRunner` 不再硬编码 `--harness acp`，改用 `resolvedHarnessName`（同 `resolveHarness`：explicit > pack/agent > config default > arg）。`--runner acp` 的 spec 也按 resolvedName 取。**`--runner facet --harness doubao` 现在真用豆包**。

## 验证（真跑）

- `facet/cli/harness-config.test.mjs` 7/7：五层解析、explicit 最高、无配置回落 dsh、空值忽略、agent 需 packId、0600 落盘往返。
- `scripts/test-facet-cli-chat.mjs` 6/6（含新增）：无配置 chat 仍 dsh（回归）；**config default=doubao → chat 解析出 doubao 且 banner 标来源 default**；`--harness claude-code` 仍给安装指引（不假装）。
- `scripts/test-facet-cli.mjs` 9/9、`acp-pack-context` 6/6 回归绿。
- **tide dry-run 实证**：config default=doubao、无 `--harness` → `harness=doubao`；`--harness claude` → `harness=claude`（解析正确，不再旁路）。

## 诚实边界（未做）

- **真进程树**（4.3）：dry-run 已证解析正确，真 `--runner facet --harness doubao` 的进程树确认待跑一轮真 backlog（机制与 chat 同、chat 已端到端验 config→doubao）。
- **完整 COMMANDS 表**（2.2）：仅并入 USAGE help 文案；机器可读 COMMANDS 表归一待 `facet-cli-machine-surface` 落地。

## 与 serving 层对齐

serving/cron 层早有 per-role `serving.harness` + 包级 `harnesses` + "task>harness>deployment default" 序（`lib/pack-manifest.js:484`、`server/cron-runner.js:1845`）。本 change 补的是 **CLI/chat/tide 这侧**缺失的默认值与三层 store，读同一"名字即选择"的语义，不造第二套。回滚 = 删 `harness.json` 即回到今日（builtin dsh）。

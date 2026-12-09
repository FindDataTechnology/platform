# Design

## Context

See proposal.md — Why. Constraints shaping the approach:

- **serving/cron 层已有 per-role `serving.harness` + 包级 `harnesses` + "task > harness > deployment default" 序**（`lib/pack-manifest.js:484`、`server/cron-runner.js:1845`）。本 change **不重造**这套；它补的是 CLI/chat/tide 侧缺失的**默认值与层级 store**，并让两侧读同一份声明语义。
- **既有 store 形可复用**：`facet/cli/key-bindings.mjs` 已经是 `(harness, task) → (harness, default)` 的 0600 JSON store（`~/.facet/key-bindings.json`）。harness 配置照抄这个形状，不发明新范式。
- **`resolveAcpAgent` 今天硬编码 claude**（`facet/cli/facet.js:3713`）：FACET_ACP_BIN → 本地 catalog 的 `claude` 记录 → PATH claude-code-acp/claude-agent-acp。要去掉"claude 唯一"的前提。
- **`facetChatRunner` 旁路 `--harness`**（`scripts/tide-run-backlog.mjs:212-224`）：固定拼 `facet chat --harness acp`，故 `--runner facet` 下 `--harness doubao` 被丢。这是 2026-12-09 实撞的 bug。

## Goals / Non-Goals

**Goals**
- 一个 `resolveHarness({packId, agentId, explicit})`，序：explicit > agent > pack > default > `dsh`。
- `~/.facet/harness.json` store（仿 key-bindings）+ `facet harness` 子命令增删查。
- chat / tide 派发 / ACP 二进制解析共用同一解析。
- 修 facet runner 旁路；`resolveAcpAgent` 按名取对应 agent。

**Non-Goals**
- 不改 harness **catalog 登记**（那是 `acp-harness-execute-rollout` 的活）；本 change 只决定"选谁"。
- 不改 serving 层的 ORCHESTRATION 声明形状；只是 CLI 侧读它。
- 不做"每个 task 一个 harness"的第四层（task 级已有 key-bindings 先例，但 harness 选择到 agent 级够用；需要再加）。

## D1. 配置 store 形状

`~/.facet/harness.json`（0600；`FACET_HARNESS_CONFIG` 可改路径）：

```json
{
  "schema": "facet-harness-config/v1",
  "default": "doubao",
  "packs": { "<packId>": "qwen" },
  "agents": { "<packId>": { "<agentId>": "opencode" } }
}
```

- 仿 `key-bindings.mjs`：`harnessConfigPath()` 读 `FACET_HARNESS_CONFIG` 否则 `<FACET_HOME||~>/.facet/harness.json`；load 容错返回 `{default:null,packs:{},agents:{}}`；save 写 0600。
- 值都是**harness 名**（不落命令、不落二进制），与 `serving.harness` 同语义——一个名字，不是可执行体。

## D2. 解析序（单一真源）

```js
resolveHarness({ packId, agentId, explicit })
  explicit ??                       // --harness on the command line always wins
  agents[packId]?.[agentId] ??      // most specific
  packs[packId] ??                  // pack-wide
  config.default ??                 // global default
  "dsh"                             // built-in fallback (today's behavior)
```

- 纯函数、无 IO（store 作为入参传入），便于单测：给定 store 与 key，断言选出的名字。
- 返回 `{ name, origin }`（origin = explicit/agent/pack/default/builtin），**如实标注来源**——一个被 agent 覆盖的 harness 和全局默认要能区分，运维/排错需要。

## D3. chat 接入

- `CHAT_DEFAULT_HARNESS` 常量**保留为 builtin fallback**，但 chat 的入场 `const harness = String(opts.harness ?? ...)` 改为 `resolveHarness({ packId: opts.packId, agentId: opts.agent, explicit: opts.harness }).name`。
- `--pack <ref> --agent <id>` 已存在——解析用它们的 id，不新加 flag。
- dsh 仍随包就绪；只有当解析结果 ≠ dsh 且无对应 agent 二进制时，给"装哪个 agent"的明确提示（沿用 `acpAgentMissingMessage`，但按 harness 名分派提示文本）。

## D4. ACP 二进制解析去 claude 硬编码

- `resolveAcpAgent({ cwd, harness })`：按 `harness` 名去 `server/acp-local-harnesses.js` 的 `localAcpSpawnSpec(harness)` 取 spec（`doubao → doubao acp serve`、`claude → node .../claude-agent-acp` 等已登记；未登记名 → 明确报"该 harness 无本地 ACP spec"）。
- `FACET_ACP_BIN` 仍最高（显式二进制）；claude 只是 `harness==="claude"` 时的候选之一。
- 找不到 → 报错文本点名"要找的 harness"与"装了没/装哪个"，不默认落到 claude。

## D5. tide 派发接入

- `facetChatRunner(task, { prompt, cwd })` 里把 `--harness acp` 改成 `--harness <resolved>`：resolved 来自 `resolveHarness({ packId: task.packId, agentId: task.agent, explicit: harnessArg })`。
- 或更简单：runner 透传调用方解析好的 `harness` 给 `facet chat --harness <name>`（若 name≠dsh 则走对应 ACP agent）。
- `tide-run-backlog` 的 `--harness` 在 `--runner facet` 下不再被丢：它进 resolveHarness 的 `explicit`。
- `--runner acp` 路径不变（已认 `--harness`）。

## Risks / Trade-offs

- **行为把 default 从 dsh 改到别的 harness 会静默切换**：所以无配置=今日行为（builtin dsh）；只有用户显式 `set-default` 才变。零配置零回归。
- **harness 名与 catalog 名要对齐**：`resolveAcpAgent` 按名取 spec，名字打错=找不到。缓解：`facet harness set` 校验名字在 catalog 已知集（本地 catalog 或 acp-local-harnesses 的键）；未知名拒绝并列出可选。
- **agent 级覆盖要求 pack/agent id 稳定**：id 由 pack manifest 给，已稳定；解析用 id 不用 display name。

## Migration

纯增量：新增 store + 子命令 + 解析函数；chat/tide 的默认值无配置时不变。回滚=删 `harness.json` 即回到今日行为。

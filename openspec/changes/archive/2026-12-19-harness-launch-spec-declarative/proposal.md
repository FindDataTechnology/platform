---
stories: [us-facet-harness-launch-spec]
---

## Stories

- us-facet-harness-launch-spec

# Proposal: harness-launch-spec-declarative — harness 启动规格声明化（Orca 式 launch spec）

## Why

`server/acp-local-harnesses.js` 名义上从 `lib/harness-catalog.json` 派生，实际还挂着按家写死的表与分支：`INSTALL_PATHS.doubao`、`DOUBAO_MODEL_ALIASES`、`CATALOG_ALIASES`，以及 `row.id === "doubao"`（-C/-y/--model/--effort）与 `row.id === "codex"`（-c model=…）两段 argv 拼装。结果是「接一家新 harness = 改 JS + 发版」；而 Orca（stablyai/orca）用 22 家声明式 AcpLaunchSpec + 共享 ACP transport 做到接一家只加一份声明。Tide 要把 execute 覆盖从 8 家铺到 20–30 家（蓝图故事 `us-facet-harness-coverage`），必须先把「加声明就能接一家」的机制立起来（用户 2026-12-19 拍板「按推荐」）。

## What Changes

- **catalog 新增 `execute.launch` 声明段（封闭 schema）**：`bins`（不走 PATH 的绝对 / `~/` 入口候选）、`modelAliases`、`defaultModel`、`defaultEffort`、`argTemplates`（封闭词表 `cwd` / `permissionBypass` / `model` / `effort`；占位符 `{cwd}` / `{model}` / `{modelJson}` / `{effort}`）。
- **`server/acp-local-harnesses.js` 改为纯声明派生**：删掉 `INSTALL_PATHS` / `DOUBAO_MODEL_ALIASES` / `CATALOG_ALIASES` 与两段 `row.id === …` 分支；入口探测读 `launch.bins` → `execute.names`（PATH）；argv 按固定顺序 `cwd → permissionBypass → model → effort` 展开 `argTemplates`；`catalogRowFor` 只认 catalog 的 `id` / `aliases`（历史别名 `acp` 补进 `claude-code.aliases`）。
- **`validateHarnessCatalog` 新校验**：`launch` 只允许 `adapter === "acp"` 的记录；未知键、非法路径、空 token、模板缺必需占位符一律点名拒绝。
- **零回归对拍**：doubao / codex 既有入参（cwd / model / effort / permissionMode）的 `localAcpSpawnSpec()` 输出与改造前逐字节一致（基线快照固化进测试）。
- **可证「加一家 = 加声明」**：测试对合成 harness（fixture-acp）零源码改动即被 `availableLocalHarnesses()` 列出、`localAcpSpawnSpec()` 按声明拼 argv/env。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `harness-catalog`: ADDED——ACP 启动规格由 `execute.launch` 声明；`validateHarnessCatalog` 拒绝坏声明。
- `harness-adapter`: ADDED——本地 ACP spawn spec 是 catalog 声明的纯函数，实现里不含按 harness 名字的分支；既有 doubao/codex 行为逐字节零回归。

## Impact

- **代码**：`lib/harness-catalog.json`（doubao / codex 加 `execute.launch`；claude-code `aliases` 补 `acp`）、`lib/harness-catalog.js`（validateHarnessCatalog 新规则）、`server/acp-local-harnesses.js`（重写为声明派生）、`test/harness-launch-spec.test.mjs`（新建）、`test/acp-model-alias.test.mjs`（对齐）、`lib/harness-catalog.test.js`（坏例）。
- **消费方零改动**：`scripts/tide.mjs` / `scripts/tide-run-backlog.mjs` / `server/tide-conductor-loop.js` / `scripts/check-tide-usage-matrix.mjs` 读 `availableLocalHarnesses()` / `localAcpSpawnSpec()` 的签名与行为不变。
- **非目标**：不动 `agent-runner/harness/acp.js` 的 ACP 协议通道；不新增 harness 条目 / 不推覆盖数（归后续 change `us-facet-harness-coverage`）；不做通用 CLI 兜底 / pty；不动在途 `acp-harness-execute-rollout` 范围。
- **兼容**：零破坏；未声明 `launch` 的 ACP 记录退化为 `acpArgs` + `acpEnv` + PATH 入口探测，行为不变。
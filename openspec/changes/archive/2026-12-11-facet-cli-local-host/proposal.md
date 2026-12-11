# Proposal

## Why

`npx @finddatatechnology/facet` 已经能把 pack 装进 13 个编辑器 target（`facet/cli/facet.js`），但「装进去」之后没有一个「就在本地跟这个 pack 对话」的入口——对话被外包给壹座网页。用户要么开浏览器、要么去装完整 IDE 扩展，摩擦大。

本 change 给 CLI 加一个本地宿主：`npx facet chat`，用 C1 的内核会话运行层在**用户自己的机器**上起会话（状态在用户机器），默认用 dsh；harness 尽量**自动发现**，一个都没有时引导装默认；模型凭证**优先用用户自己的 key + base url**，可完全离线，平台登录（词元）只是可选便捷项。

## What Changes

- **新增 `facet chat`**：本地起一个会话（REPL / 单轮 `--prompt`），底层调 C1 的 `createSession`；状态落用户根（与记忆路由一致），不依赖任何云端服务。
- **harness 自动发现**：扫 `SKILLS_SUBDIR` 已声明的 13 个落点（`~/.claude`、`~/.cursor`、`~/.codex`、`~/.gemini`、`~/.qwen`、`~/.opencode`…）判断本机装了哪些；默认 harness 取 **dsh**（facet 自带 SDK，无需外部二进制）；`--harness <name>` 可覆盖。
- **零命中引导**：一个 harness 都没发现时，仍可用 dsh 直接跑（它是内建的，不需要"装"）；若用户要装外部 harness，给一条明确指引，而不是静默失败。
- **新增 `facet provider`**：配置用户自己的模型凭证 `{baseUrl, apiKey, model}`，写 `~/.facet/provider.json`（0600）；命令/env 显式 > 文件 > 词元登录 > 无。**不强制、不默认绑定平台账**。
- **`facet install` 复用自动发现**：不带 `--target` 时，装到"发现到的那个（唯一时）"或让用户选（多个时），不再强制手填 target。

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `facet-editor-cli`: 补「本地会话宿主 `chat`」「harness 自动发现」「用户 provider 配置 `provider`」三条行为；现有「装技能进编辑器 target」等不变。

## Impact

- **代码**：`facet/cli/facet.js`（新增 `chat` / `provider` 子命令 + 自动发现）、`facet/cli/package.json`（依赖内核会话运行层与 dsh SDK）、`~/.facet/provider.json` 读写（0600）。
- **依赖**：`@finddatatechnology/facet-kernel`（C1 会话运行层）、`@deepseek-ai/dsh-sdk-*`（dsh 默认 harness）。
- **数据**：用户根新增 `~/.facet/`（provider.json + 会话历史可选）。
- **风险**：dsh 在用户机器首次起会话需 SDK 就绪（npm 随包装）；若用户机器无 node 兼容环境，chat 不可用——给出清晰前置提示。
- **验收**：一台只装了 node 的机器，`npx facet provider` 配自己的 baseUrl+apiKey → `npx facet chat --prompt "..."` 离线跑通一轮，不触达平台。

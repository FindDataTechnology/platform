# Design

## Context

See proposal.md — Why。关键现状（`facet/cli/facet.js`）：

- 已有 `install` / `list` / `search` / `connect` / `prefs` / `--write-mcp`，支持 13 个 `--target`。
- `SKILLS_SUBDIR` 已把每个 target 映射到 `~/.<dir>`（claude-code→.claude、cursor→.cursor、codex→.codex、gemini-cli→.gemini、qwen→.qwen、opencode→.config/opencode…）——**自动发现的地图已现成**，缺的只是"扫这些目录挑命中"的逻辑。
- 无 `chat` 子命令，无本地会话；无 `provider` 子命令。

## Goals / Non-Goals

- **Goal**：`facet chat` 在本机跑会话，默认 dsh，BYOK 可离线。
- **Goal**：`install` / `chat` 自动发现 harness，`--target`/`--harness` 覆盖。
- **Non-Goal**：不做托管会话（C3）、不做网页对话面板（C4）。
- **Non-Goal**：不重写 install 的落盘契约（沿用现有 target 写入逻辑）。

## Decisions

### D1：默认 harness = dsh（内建），不依赖外部二进制

dsh 是 facet 包自带的 `@deepseek-ai/dsh-sdk-*`，`npx facet` 时即就绪；它不需要"装一个外部 CLI"。`--harness acp` 等外部 harness 则需用户具备对应 spawnSpec（如 `claude-code-acp` 二进制）。

- 备选：默认 ACP。否决——ACP 要外部二进制，违背"零命中也能直接跑"。

### D2：自动发现是"扫目录"，不加探测进程

`existsSync(~/.<dir>)` 即可判定，不启动任何 harness 进程来探测。目录表复用 `SKILLS_SUBDIR`。

- 备选：起进程探测版本。否决——慢且有副作用，发现只需"是否在"。

### D3：provider 文件落 `~/.facet/provider.json`（0600），解析序固定

`chat` 起会话前按 命令/env 显式 > provider.json > `facet connect` 的词元 token > 无 解析，交给内核会话运行层注入。绝不默认平台账。

- 备选：只读 env。否决——用户不想每 shell 导出变量；文件是持久且可控（0600）的。

## Risks / Trade-offs

- [用户机器无 node 兼容环境] → dsh SDK 要求 node ≥22.5；CLI 启动时检测并给前置提示。
- [provider 文件泄露] → 0600 权限；不打印明文 key（回显掩码）。
- [自动发现误判] → 只判目录存在；多个命中让用户选，不猜。

## Migration Plan

1. 加 `provider` 子命令（读写 provider.json）。
2. 加自动发现函数，接入 `install`（不带 target 时）。
3. 加 `chat` 子命令，接内核会话运行层。
4. 回滚：三个都是 CLI 增量子命令，删除即回到现状。

## Open Questions

- REPL 是否需要——先支持 `--prompt` 单轮 + 简单 REPL 循环，二选一可后补。

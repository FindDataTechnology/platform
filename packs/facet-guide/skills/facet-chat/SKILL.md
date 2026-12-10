---
name: facet-chat
description: 在本机跑一轮谦面会话（内建 dsh 或外部 ACP agent，可带 pack 的 persona+技能+MCP，BYOK 不触达平台）。当用户说用 facet 跑一轮、facet chat、本地会话、带 pack 聊时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.1"
---

# 跑一轮本地会话（facet-chat）

`facet chat` 在本机起一轮会话：调内核 createSession + turn，harness 由 facet 解析，凭证用你自己的（BYOK），**不触达平台**。

## 基本

```bash
facet chat --prompt "..."                          # 内建 dsh 跑一轮
facet chat --harness doubao --prompt "..."         # 用豆包 ACP
facet chat --pack <packRef> --agent <id> --prompt "..."   # 带 pack 的 persona+技能+MCP
```

- `--prompt` 单轮；缺省在 TTY 上进 REPL（`/exit` 结束）。
- `--json` 出结构化回合结果 `{ok, text, stopReason, harness, model, sessionId, pack, elapsedMs}`，分发器读这一行。
- `--resume last` 续接同 cwd 的 ACP 会话。

## 前置

- 模型凭证：`facet provider --base-url <url> --api-key <key>`（BYOK），或 `facet key provision`（平台词元键）。
- 外部 ACP agent（豆包/claude…）：`facet harness` 选，或用 `--harness <name>`。

## 纪律

- 会话状态落 `~/.facet/chat`，不进代码仓。
- 带 `--pack` 时 persona+技能+MCP 会物化并注入 ACP 会话；MCP 真接入取决于 harness（claude 收 HTTP MCP，doubao 只 stdio→跳过）。

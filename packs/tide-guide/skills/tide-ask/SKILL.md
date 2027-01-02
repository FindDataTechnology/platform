---
name: tide-ask
description: 对跑过或跑完的 tide worker 续问一句（facet chat --resume 回到同一会话），常用于问为什么 blocked / 让它补做。当用户说追问 worker/续问任务/让 agent 继续时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.70.0"
---

# 追问一个 worker（tide-ask）
> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。

```bash
tide ask <taskId> "为什么 blocked / 把 xx 补上" [--harness <name>] [--model <m>] [--cwd <dir>]
```
用任务记录的会话 id 执行 `facet chat --resume`，接回**同一 worker 会话**（上下文都在），落点是派发时记录的 runCwd。
## Input
`<taskId>` 必填（缺省从最近 tide list 推断）；`--harness` 缺省取 `FACET_HARNESS` env 或 `~/.facet/harness.json` 的 priority 首个本机可用通道（通常 `doubao-cdp`）；可写通道名或 facet catalog 名（`dsh`/`acp`/`doubao`/`claude`/`codex`…）。`--cwd` 缺省取 runCwd。

## Handle states
- **If 续问成功**: worker 回到同一会话。
- **If 无 sessionId**: `--session <sid>` 兜底，或 runCwd 里 `facet chat --resume last`。
- **If 会话目录不存在 / taskId 查不到**: `--cwd` 重试；`tide list --all` 找真 taskId。

## Output
完成后面向用户报告：
- 先 `tide show bl-facet-components` 看 `facet-components  · [ready]  (bl-facet-components)` 与 gate 判词。
- 「已续问 worker」+ worker 首轮回复摘要。
- 失败报原因与补救命令。

## Guardrails
- `--harness` 收 harness / tide 通道名（`doubao`、`doubao-cdp`、`dsh`、`acp`…），不限于 `dsh|acp`；ask 不重跑 gate、不新开会话（用 `--resume`）。

## Entry types
**模糊**（「那个 block 住了问问」）→ 从最近 taskId 推断；**点名**（「ask bl-x '补证据'」）→ 直接执行。

内部判定/flag 全表与完整操作手册见 references/ask-internals.md（agent 用）；harness 选择见同包 tide-dispatch 的 harness-matrix.md。

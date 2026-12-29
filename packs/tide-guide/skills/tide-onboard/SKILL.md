---
name: tide-onboard
description: 装完 tide 后第一次自检：判断当前 harness 在哪一档（命令/Bash、MCP 工具、纯对话），给出可行动的下一步命令。tide 命令找不到、刚换了一个 harness、或不知道从哪开始时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(npx:*)
license: MIT
metadata:
  author: finddata
  version: "1.63.0"
---

# 装完先自检（tide-onboard）
装完 tide-guide 的第一站。自检没跑完不要派发——先答出「我在哪一档、缺什么、下一步敲什么」。

## 第 0 步：入口自检
```bash
if command -v tide >/dev/null; then echo "tide"
elif command -v facet >/dev/null; then echo "facet tide"
else echo "npx"
fi
```
三级语义等价（npx 级 = `npx --yes @finddatatechnology/facet tide …`）；后续一律用命中的同一前缀；全不通落对话档。

## 1-2. 体检（只读）
```bash
facet doctor && facet harness list   # facet 不在 PATH 用第 0 步命中的 npx 前缀跑
```
每条 ✗ 翻成「缺什么 + 下一步敲什么」，不要只贴原始输出。

平台默认连接（永忆 fd-memory + 知库 library）也在这里看：
```bash
facet connect --platform status     # 首次 connect/chat 已通知并默认启用；用户可 --platform off 取消
```
- 若显示未找到永忆凭据：先告诉用户，并给 `yongyi connect claude-code --url http://127.0.0.1:49375 --as <身份>`（或设置 `YONGYI_TOKEN_CLAUDE_CODE`）；不要假装已挂载。
- 用户明确不想连接：执行 `facet connect --platform off`（或让用户设 `FACET_MCP_OBLIGATIONS=0`）。

## 2.5 Facet Core 自检（不打开看板；直接在当前 harness 里用）
先 `command -v facet`；若 PATH 没有（豆包 Bash 沙箱等），改试 `/opt/homebrew/bin/facet` 或 `~/.facet/bin/facet-runtime`，能执行就用它继续。
```bash
facet core status                                       # 自检：返回 ok:true 且 data.tools[] 非空
facet core call facet_core_steward_overview --args '{"recentLimit":3}'
facet core call facet_core_tide_status --args '{}'
```
- 有 MCP 工具档时优先调 `facet_core_status` / `facet_core_tide_status` / `facet_core_steward_overview`（同一信封 `{schema:"facet-core-tool-result/1", ok, tool, data|error}`）；没有 MCP 工具或拿不到工具列表时再走上面 Bash 档。
- `facet core` 报未知子命令（旧 CLI）或 `ok:false`：如实说明 Core 未接通，不阻塞 tide 主流程——继续用本口令的 `tide` / `facet tide` 命令，并给用户 `facet connect --target <harness>` 或 `facet core install --target claude-code|cursor|gemini-cli|qwen|codex` 补写本地 `facet-core` MCP。
- `steward_overview.data.escalations.live.ok === false` 表示消息库 PG 未接通（不是 0 条升级）；`tide_status` 的 JSON 很大，只摘要波次/活跃任务/队列健康度。
- 所有已知 ACP harness（claude / acp / codex / doubao）由 `facet chat` / `facet work` 在 `session/new` 自动挂载 `facet-core` MCP；若当前会话没有 `facet_core_*` 工具（例如不在 facet 会话中、CDP 桥不承载、或排障设置 `FACET_CORE_MCP=0`），直接用 Bash 档 `facet core call ...`；**不要因为没有 MCP 就让用户去打开 Facet 看板**。升级 CLI 后旧技能副本用 `facet skills sync` 刷新。
- 开发模式自检：`facet mode validate --strict-abilities --repo .`（8 个内置模式：fast-sprint/bdd/spec-driven/ddd/discovery/tdd/hybrid/solution-design；strict 把能力缺失升级为失败）、`facet mode list --repo .` 看 active、`facet mode recommend --goal "..."` 让 AI/客户选模式；泵与批次看 `/sprint` 看板或 `facet sprint status --id <id>`，实验/阶段覆盖/对象文档详见 `tide-sprint`。

## 3. 按档给下一步
| 档位 | 判据 | 能做什么 |
|---|---|---|
| 命令档 | 命中 tide/facet tide | status/dispatch/ask/merge 全部 |
| 工具档 | 有 MCP 无命令 | 查安装与市场；台账请用户贴回 |
| 对话档 | 无 Bash 无工具 | 给可复制命令清单 |

派发前：无 ACP agent 先 `--dry-run` 验计划、真要跑用 `--harness dsh`；无角色包给 `--pack` 或 `--no-role`（**不等于默认**）。

## Input
参数缺省假定刚装完/刚切环境；「帮我看看 tide 能不能用」这类歧义先确认是自检还是问答。

## Handle states
- **If 命中 tide/facet tide/npx**: 命令档用同一前缀（npx 首次较慢）；全不通→对话档。
- **If doctor 有 ✗**: 按下一步逐条做，全 ✓ 再派发。
- **If Facet Core 不通**: 先分清是 CLI 旧/未接 MCP 还是存储未接线；CLI 旧则给升级/重连路径，MCP 缺失用 `facet core install` 或改走 Bash `facet core call`，不要卡在「必须打开看板」。

## Output
完成后面向用户报告：档位（命令/工具/对话）+ 能做什么；工具/对话档给清单：
- 命令档：doctor 结果 + 缺项。
- 工具/对话档：可复制命令清单。

## Guardrails
- 不假称执行过没执行的命令、三档不以空答案收尾；doctor 没跑完不派发、`--no-role` 不当默认。

## Entry types
**模糊**（「tide 不对劲」）→ 自动判断档位；**点名**（「跑一下 onboard」）→ 直接执行自检。选哪个 harness 跑 worker 必读同包 tide-dispatch 的 harness-matrix.md。
---
name: tide-onboard
description: 装完 tide 后第一次自检：判断当前 harness 在哪一档（命令/Bash、MCP 工具、纯对话），给出可行动的下一步命令。tide 命令找不到、刚换了一个 harness、或不知道从哪开始时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(npx:*)
license: MIT
metadata:
  author: finddata
  version: "1.16.0"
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

## Output
完成后面向用户报告：档位（命令/工具/对话）+ 能做什么；工具/对话档给清单：
- 命令档：doctor 结果 + 缺项。
- 工具/对话档：可复制命令清单。

## Guardrails
- 不假称执行过没执行的命令、三档不以空答案收尾；doctor 没跑完不派发、`--no-role` 不当默认。

## Entry types
**模糊**（「tide 不对劲」）→ 自动判断档位；**点名**（「跑一下 onboard」）→ 直接执行自检。选哪个 harness 跑 worker 必读同包 tide-dispatch 的 harness-matrix.md。
---
name: tide-onboard
description: 装完 tide 后第一次自检：判断当前 harness 在哪一档（命令/Bash、MCP 工具、纯对话），给出可行动的下一步命令。tide 命令找不到、刚换了一个 harness、或不知道从哪开始时使用。
allowed-tools: Bash(tide:*), Bash(facet:*), Bash(npx:*)
license: MIT
metadata:
  author: finddata
  version: "1.8.1"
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
三级语义等价：同一个 CLI，只是入口不同（`npx` 那级需要网络）。后续所有 `tide …` 换成本次命中的**同一前缀**；三级全不通 → 跳到对话档。

## 1. 找入口（逐级试，命中即停）
（如果第 0 步发现 tide 或 facet，则用它们；否则用 npx）
```bash
if command -v tide >/dev/null; then tide --help | head -1
elif command -v facet >/dev/null; then facet tide --help | head -1
else npx --yes @finddatatechnology/facet tide --help | head -1; fi
```

## 2. 体检（只读，不改环境）
```bash
facet doctor
facet harness list
```
`facet` 不在 PATH 时，用第 1 步命中的 `npx --yes @finddatatechnology/facet …` 前缀跑同两条。每条 ✗ 翻成「缺什么 + 下一步敲什么」，不要只贴原始输出。

## 3. 按档给下一步
| 档位 | 判据 | 能做什么 | 不能做什么 |
|---|---|---|---|
| 命令档 | 第 1 步命中 `tide` 或 `facet tide` | 全部：status / dispatch / ask / merge；status 给真实台账或诚实的「还没有波次」 | — |
| 工具档 | 无命令面，有 MCP/工具面 | 查安装与市场；本地台账请用户跑 `tide status --json` 后贴回 | 不能声称自己跑过命令 |
| 对话档 | 无 Bash、无工具 | 给可复制的命令清单与能力边界 | 同上；不能伪造派发结果或任务状态 |

三档都不得以空答案收尾，也不得假称执行过没执行的命令。

## 4. 第一次派发前
- **一个 ACP agent 都没有**：`tide dispatch … --dry-run` 只验计划、不派发、不留 open 波次；真要跑用 `--harness dsh`——内建会话线，只需 `facet provider` 的模型键，不需要 ACP worker。
- **没有角色包**：默认角色包路径不存在时真派会被拒；给 `--pack <role-pack>`，或显式 `--no-role`——后者丢失实施岗约束，只用于 A/B 对照，**不等于默认**。

## 失败了怎么办
- `tide: command not found` → 回第 1 步换前缀（`facet tide …` / `npx …`），不要再敲裸 `tide`。
- `facet: command not found` → `npx --yes @finddatatechnology/facet …`（需要网络）；仍不可用就落到对话档。
- doctor 有 ✗ → 按它给的下一步逐条做；全 ✓ 再派发。

## Input
tide-onboard 不需要显式参数——它回答的是「我在哪一档」这个环境问题。参数缺省时假定用户刚装完或刚切环境。如果用户说了「tide 找不到」「不知道从哪开始」但没明确说「自检」，从上下文推断是否触发——歧义时（如「帮我看看 tide 能不能用」）先确认是跑自检还是单纯问答，再决定路径。

## Handle states
- **If 第 0 步命中 `tide` 或 `facet tide`**: 走命令档，第 2 步用同一前缀；第 3 步给出全部可做的操作。
- **If 第 0 步命中 `npx`**: 同命令档，但需网络；告知用户「首次运行可能较慢」。
- **If 第 0 步全不通**: 跳到对话档，给可复制的命令清单，不声称执行过命令。
- **If doctor 有 ✗**: 按它给的下一步逐条做；全 ✓ 再派发。

## Output
- **命令档**: 报告「你在命令档，能做 status/dispatch/ask/merge」，列第 2 步 doctor 结果，标记缺什么。
- **工具档/对话档**: 报告「你在 N 档」，给可复制的命令清单；doc 不足时继续给排查路径。

## Guardrails
- 不假称执行过没执行的命令。
- 不在 doctor 没跑完就派发。
- 不用 `--no-role` 当默认（丢失实施岗约束）。
- 三档都不得以空答案收尾。

## Entry types
- **Vague / 模糊**: 用户说「tide 不对劲」「帮我看看」——自动判断档位，入口不显式。
- **Explicit / 明确点名**: 用户说「跑一下 onboard」「tide 自检」——直接执行入口自检。

**选哪个 harness 跑 worker：必读同包 `tide-dispatch` 的 `harness-matrix.md`**（启动宽窗、豆包模板、fable 红线）。
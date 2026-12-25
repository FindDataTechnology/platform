---
name: tide-harness-usage
description: 在任何 AI harness（claude/codex/doubao/qwen/gemini…）里正确驱动 tide 的一页式入口：选哪个 harness、模型怎么配、启动/续跑/凭证的实测陷阱。
metadata:
  author: finddata
  version: "1.14.0"
---

# tide 在 AI harness 里的用法（一页入口）

本页是索引，不重复细节：**完整矩阵读 `../tide-dispatch/references/harness-matrix.md`**；命令面细节读 `references/usage-internals.md`（含三域调用键）。

> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。

## 三步上手

1. **选 harness**：`facet harness list` 列出的就是本机合法值（从 `lib/harness-catalog.json` 派生）。tide lane 默认 doubao（20min 死线）；多文件/前端/路由的实活声明 `harness: claude`（40min）。
2. **配模型**：`~/.facet/harness.json` 的 `models.<harness>` 或岗位级 `rolePrefs`；跨家族模型名被台账注册闸拒收（fable 发给 doubao = 1 秒死）。
3. **跑**：`tide dispatch --changes <id> --repo . --cwd .` 走完整流水线；或 `facet chat --harness <name> --pack <role-pack> --agent <role> --prompt "..."` 跑单回合。

## Handle states

- **If ACP 握手超时 (30s)**: 设 `ACP_STARTUP_TIMEOUT_MS=120000` 重试——8GB 机多 lane 并行时 30s 必炸。
- **If claude `--model` 被 settings.json 压掉**: 换网关别名（`~/.claude/settings.json` 的 `model` 优先于 CLI flag）。
- **If harness 启动后无回报**: 读台账 `tide list`/`tide events` 判三态（在思考/已死未结算/未死未动），别凭感觉 kill lane。
- **If 跨家族模型名被拒**: 换同家族模型名。
- **If 豆包 harness 报未登录 / 401**: 用豆包 CLI 自带账号命令重登（`~/.local/share/doubao-native/node_modules/.bin/doubao` 的 `auth status` → `logout` → `login --qr=png`，见矩阵七）；别翻 tide / ACP 配置找登录入口。

## Input

- **参数缺省**：用户说「配 harness」「用哪个 harness」而无显式参数——选 `facet harness list` 列出的第一个可用值；`--harness` 缺省为内建 `dsh`；`--model` 缺省取 `~/.facet/harness.json` 里该 harness 的默认模型。
- **歧义**：多个 harness 可用且用户没说清——列出 `facet harness list` 让用户选，不要猜。

## Output

- **成功**: 报告 harness 名称、模型、启动方式（tide dispatch 或 facet chat）与凭据验证结果。
- **失败**: 报告失败原因（握手超时 / 模型名被拒 / 凭证缺失）+ 具体修复命令。

## Guardrails

- `--expect-json` 是豆包 CLI 原生 flag，facet 不认——一律用 `--json`。
- 只用同家族模型名（跨家族被注册闸拒收）；不靠 CLI `--model` 压 `~/.claude/settings.json` 的 `model`——换网关别名。
- 给不支持 MCP 的 harness（如 doubao）写 prompt 时，**不许要求它调 MCP**——它手里没有，会空转。

## Entry types

- **Vague / 模糊**: 「帮我配一下」「用哪个好」——自动选 `facet harness list` 第一个可用值。
- **Explicit / 明确点名**: 「用 claude 跑」「配 doubao model」——直接走指定 harness。

references/usage-internals.md（agent 用）
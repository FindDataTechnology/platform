---
name: tide-harness-usage
description: 在任何 AI harness（claude/codex/doubao/qwen/gemini…）里正确驱动 tide 的一页式入口：选哪个 harness、模型怎么配、启动/续跑/凭证的实测陷阱。
metadata:
  author: finddata
  version: "1.8.1"
---

# tide 在 AI harness 里的用法（一页入口）

本页是索引，不重复细节：**完整矩阵读 `packs/tide-guide/skills/tide-dispatch/references/harness-matrix.md`**；
tide 命令面细节读 `references/usage-internals.md`；凭证域读 `references/credential-domains.md`；
排障读 `references/troubleshooting.md`。

入口自检与档位见 `tide-onboard`（第 0 步）；入口梯度 `tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide`。

## 三步上手

1. **选 harness**：`facet harness list` 列出的就是本机合法值（2026-12-14 起从
   `lib/harness-catalog.json` 派生：装了什么 ACP 入口就能用什么）。 tide lane 默认
   doubao（20min 死线）；多文件/前端/路由的实活声明 `harness: claude`（40min）。
2. **配模型**：`~/.facet/harness.json` 的 `models.<harness>` 或岗位级 `rolePrefs`；
   **跨家族模型名会被台账注册闸拒收**（fable 发给 doubao = 1 秒死，已两次实证）。
3. **跑**：`tide dispatch --changes <id> --repo . --cwd .`（走完整流水线），
   或 `facet chat --harness <name> --pack <role-pack> --agent <role> --prompt "..."` 跑单回合。

## 三个最常见的坑（全文见矩阵）

- claude 的 `--model` 会被 `~/.claude/settings.json` 的 `model` 压掉——换网关别名，别换 flag。
- ACP 启动握手要宽窗口（`ACP_STARTUP_TIMEOUT_MS=120000`），8GB 机多 lane 并行时默认 30s 必炸。
- 「卡住没回报」先读台账：`tide list`/`tide events` 判「在思考/已死未结算/未死未动」三态，
  别凭感觉 kill lane。

references/usage-internals.md（agent 用）

---
name: tide-role
description: 与特定岗位对话：列岗位（harness/model/工具面）、开带岗位 persona 的会话（--change 注入计划与 gate 上下文）、续聊最近会话。当用户说找某个岗位聊、拿实施岗视角看拆法、和 proposer 讨论变更、追问岗位意见时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.8.1"
---

# 与特定岗位对话（tide-role）

> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。

## 第 1 步：看有哪些岗位

```bash
tide role list [--json]
```

输出岗位表（角色 / 当前 harness+model / 可用工具面）。七岗与对应 agent id（`scripts/tide-role.mjs` 的 `ROLE_AGENT_IDS`，两处漂移由 `scripts/tide-role.test.mjs` 的 manifest 对拍判红）：

| 岗位 | agent id |
|---|---|
| planner | tide-planner |
| proposer | tide-proposer |
| implementer | tide-implementer |
| reviewer | tide-reviewer |
| verifier | tide-verifier |
| steward | tide-steward |
| dispatcher | tide-dispatch |

## 第 2 步：开一个岗位会话

```bash
tide role open <role> [--change <change-id>] \
    [--harness h] [--model m] [--pack dir] [--cwd dir] [--json] [--timeout ms]
```

- `<role>`：上一步列出的岗位名，**精确匹配**——`implementer` 可以；`impl` 这类简称和 `tide-implementer` 这类 agent id 都会被判「未知岗位」（代码只认 `ROLE_AGENT_IDS` 的键，没有简称展开）。
- `--change <id>`：自动注入该 change 的 tasks.yaml 计划与台账 gate 状态到开场 prompt——岗位带着上下文聊天。
- 未加 `--change`：岗位只有 persona 无上下文，适合泛泛聊该岗位方法论。
- 会话落台账（`role_sessions` 表），看板可见。

## 第 3 步：续聊

```bash
tide role chat <role> "你的问题"
```

续该岗位最近会话（`facet chat --resume`），上下文都在。可选参数与 `open` 同组（`--harness` / `--model` / `--cwd` / `--pack` / `--json` / `--timeout`）；缺省沿用该会话上次的 harness/model/cwd。

## 什么时候用

- 拿某个岗位的视角看一个 change 的拆法、约束、验收——而不是只看代码。
- 澄清需求时让 implementer 先读一遍 change 再给意见。
- 让 proposer 讨论「这个领域该调研什么」。
- 追问岗位意见（why blocked / 换一种拆法行不行）。

## 人会犯的错

- 把 `<role>` 写成 pack 名或 agent id：用岗位名（`implementer` / `proposer`），不是 `tide-implementer`。
- 以为 `open` 会自动读代码：它只注入 tasks.yaml 与 gate 摘要；让岗位深度读代码要手动 prompt。
- `--change` 传不存在的 change id：会话会起但没有上下文——先用 `tide status` 或 `openspec list` 确认 change 在途。

## 失败了怎么办

- **未知岗位**：退出非零并列出合法岗位集（`ROLE_NAMES`：planner / proposer / implementer / reviewer / verifier / steward / dispatcher）——不静默起无 persona 的裸会话。
- **岗位 pack 不在本机**：给 `--pack <pack 目录>` 或确认默认 pack 路径可读。
- **岗位不在当前 pack**：`tide role list` 会标「pack 无此 agent」（本机默认 pack 的 planner 即是）——`open` 报错并提示用 `--pack` 指定含该 agent 的包，不会静默起裸会话。
- **facet 不可用**：先跑 `tide-onboard` 恢复入口。
- **无历史会话**（`role chat` 报无记录）：先 `tide role open <role>` 开首个会话。

## 内部判定

岗位 agent id 与 pack manifest 对拍见 `scripts/tide-role.mjs` 的 `ROLE_AGENT_IDS`；session 台账表由该模块自建（不碰 wave-ledger DDL）。
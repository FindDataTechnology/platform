---
name: tide-role
description: 与特定岗位对话：列岗位（harness/model/工具面）、开带岗位 persona 的会话（--change 注入计划与 gate 上下文）、续聊最近会话。当用户说找某个岗位聊、拿实施岗视角看拆法、和 proposer 讨论变更、追问岗位意见时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.15.0"
---

# 与特定岗位对话（tide-role）

> **第 0 步：入口自检**：`tide` → `facet tide` → `npx --yes @finddatatechnology/facet tide` 逐级试；档位与降级见 `tide-onboard`。先跑 `tide role list` 看可用岗位。

## Input

- `<role>`：岗位名，精确匹配 `ROLE_AGENT_IDS` 键（`implementer` 可以；`impl` 简称和 `tide-implementer` agent id 都会被判未知岗位）。
- `--change <id>`：可选，注入该 change 的 tasks.yaml 计划与 gate 上下文；缺省则岗位只有 persona 无上下文。
- **歧义时**：岗位名不明确时列出合法岗位集让用户选，不替猜。

## Handle states

- **If 岗位不存在**：退出非零并列出合法岗位集，不静默起裸会话。
- **If pack 无此 agent**：`open` 报错并提示 `--pack <pack目录>`，不静默起无 persona 会话。
- **If 无历史会话**（`role chat` 报无记录）：先 `tide role open <role>` 开首个会话。
- **If facet 不可用**：先跑 `tide-onboard` 恢复入口。

## 第 1 步：看有哪些岗位

```bash
tide role list [--json]
```

输出岗位表（角色 / 当前 harness+model / 可用工具面）。七岗 = planner / proposer / implementer / reviewer / verifier / steward / dispatcher；agent id 一般是 `tide-<role>`，唯 dispatcher 是 `tide-dispatch`（真源 `scripts/tide-role.mjs` 的 `ROLE_AGENT_IDS`，漂移由 `scripts/tide-role.test.mjs` 的 manifest 对拍判红）。

岗位职责里已写入证据链：验证岗与审核岗带 `tide-ci-evidence-mapping` 技能（CI 原始材料→受管映射→verify-evidence-bundle），主理人合并前确认映射与 provenance 快照完整；讨论 CI 证据/映射时可直接 `open verifier --change <id>` 或读 `tide-evidence`。

## 第 2 步：开一个岗位会话

```bash
tide role open <role> [--change <change-id>] \
    [--harness h] [--model m] [--pack dir] [--cwd dir] [--json] [--timeout ms]
```

- `--change <id>`：自动注入该 change 的 tasks.yaml 计划与台账 gate 状态到开场 prompt；未加则岗位只有 persona（适合泛聊方法论）。
- 会话落台账（`role_sessions` 表），看板可见。

## 第 3 步：续聊

```bash
tide role chat <role> "你的问题"
```

续该岗位最近会话（`facet chat --resume`），上下文都在。可选参数与 `open` 同组；缺省沿用该会话上次的 harness/model/cwd。

## Output

完成岗位会话后向用户报告：
- 会话已开/已续 + 使用的岗位与 harness/model；
- 岗位回复摘要（关键观点/建议/下一步）。

## Guardrails

- 不把 `<role>` 写成 pack 名或 agent id——用岗位名（`implementer` / `proposer`）。
- 不以为 `open` 会自动读代码——它只注入 tasks.yaml 与 gate 摘要，让岗位深度读代码要手动 prompt。
- 不静默起无 persona 的裸会话——岗位不存在或 pack 无 agent 时必须报错。
- 不跳 `tide role list` 直接猜岗位——先列后选。

## Entry types

- **模糊**（「找某个岗位聊聊」）→ 列岗位让用户选。
- **点名**（「open implementer --change bl-xxx」）→ 直接执行。
- **泛聊**（「implementer 方法论是什么」）→ 不带 --change，用 persona 泛聊。

## 与单步 skill 的关系

`tide-role` 是会话面，不是新动词。你随时可以跳到 `tide-status` 看进度、`tide-dispatch` 派任务。
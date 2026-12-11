---
story: none
story_exempt_reason: "tasks.yaml 卡 command 字段未执行的真缺陷修复——机制面"
---

# Proposal: tide-card-acceptance-command-field

## Why（tide 真缺陷，2026-12-12 快照 28 实证）

tasks.yaml 卡的 command-succeeds 判据普遍用 `command:` 字段拼命令（tpo 15 卡、
mig61、ledger-repo-repoint 等），但 gate 评估器（facet/acceptance/acceptance.js）
只读 `assertion.target`；server/tide-task-plan.js 的 plan 校验器原样透传 acceptance
（不过滤字段），于是 `command` 在任务登记时被丢——**卡上写的命令从未被执行**，
command-succeeds 实际判的是 worker 回合退出码。

后果：tpo 1.1 两轮 gate fail（三张 command 卡全 fail，而命令手跑全过）。3.3 之所以
"过"，是蒙对了 worker 回合成功——判据域与名声不符。

同一坑在 acceptance.yaml 路径已修过（lib/story-evidence-decl.js:71-75 的
command→target 归一，注释还写着「measured 2026-12-11: acceptance evidence came
back null」）；tasks.yaml 路径漏了。

## What Changes

server/tide-task-plan.js 的 plan 校验返回前，对每条 acceptance 做同款归一：
`command` → `target`（target 缺省时），并显式拒绝两者都缺的 command-succeeds。

## 判据

- 单测：tasks.yaml 卡 command-succeeds 用 command: → 登记后 acceptance[].target 在
- 实跑：tpo 1.1 regate 三条命令真执行（文件存在、manifest 校验、guides-alignment 测试）

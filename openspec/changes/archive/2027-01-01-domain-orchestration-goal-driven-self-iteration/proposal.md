---
stories:
  - us-goal-driven-self-iteration-orchestration-loop
  - us-goal-driven-self-iteration-acp-packet-parallel
  - us-goal-driven-self-iteration-evidence-self-iteration
---

# goal-driven-self-iteration 编排故事载体：3 条长程编排故事 · 6 个场景

## Stories

- us-goal-driven-self-iteration-orchestration-loop
- us-goal-driven-self-iteration-acp-packet-parallel
- us-goal-driven-self-iteration-evidence-self-iteration

## Why

蓝图 `product-blueprints/goal-driven-self-iteration.yaml` 的编排故事已经把 `links.changes` 指向本 change，
但载体目录此前不存在：Goal Loop 扫描把它们判成 orphan-link 缺口，派出的包又因为
change 源文档缺失在 preflight 空转。本 change 只做**载体登记**——不改故事正文与验收、
不改 module 实现、不把任何故事手改成 verified。

## What Changes

1. `task` 骨架（`tasks.md` / `tasks.yaml`）：声明必做步骤与可核对的勾选清单。
2. `acceptance.yaml`：把每条编排故事的场景声明为可执行的确定性巡检命令。
3. `verification/bindings`：每个场景一条绑定，指向真实存在的测试文件。

## 不做

- 不新增/修改模块实现（`domains/*/pattern-modules/*/implementation.json` 不动）。
- 不改故事 `status`：verified 只能由台账 + 证据得出，不能手改。

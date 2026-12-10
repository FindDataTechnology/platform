---
name: tide-dispatch
description: 把一个 OpenSpec change 派发成 tide 波次交给 ACP worker（豆包/claude/qwen…）真跑，可绑 pack 带 persona+技能+MCP。当用户说派任务/派活/开波次/dispatch 一个 change 给 agent 时使用。
allowed-tools: Bash(tide:*), Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.1"
---

# 派发一个波次（tide-dispatch）

tide 把 OpenSpec change 变成任务卡，交给 ACP worker 真跑，收敛后过确定性 gate。派发前先确认三件事：**隔离 worktree、change 存在且可编码、harness 有凭证**。

## 派发

```bash
tide dispatch --changes <change-id>[,<id2>] --repo <仓> --cwd <隔离worktree> \
     [--harness doubao|claude] [--model <m>] \
     [--pack <packRef> [--agent <id>]]      # 绑 pack：worker 带 persona+技能+MCP
```

- `--cwd` 必须是**隔离 worktree**，别在共享主树派（多会话并发写同仓会互相踩）。
- 不指定 `--harness` 走 `facet harness` 的分层默认（显式 > agent > pack > 全局 > dsh）。
- 绑了 `--pack` 一定走 facet runner（persona/技能/MCP 由 `facet chat --pack` 物化进回合）。
- 先 `--dry-run` 看计划（分类、跳过项）再真派。
- 目标树刚有新提交/脏文件会被防撞门拒（REPO_IN_FLIGHT）——确认是你自己的 worktree 时加 `--allow-in-flight`。
- 派发失败后可原样重派：驱动不会在半路留下毒任务行（旧 `bl-<change>` 行会被回收，active claim 除外）。

## 派前自查

```bash
tide status                # 已有同 fleet 的 open wave？一个 fleet 同时只跑一个
facet harness list         # worker 用谁、凭证就绪没
```

- 环境依赖型任务（真机/CI 结论/独立仓）会被分类剥离出验收标准并在 prompt 里标 BLOCKED——worker 不该假勾，你也不该期待它做完这些。
- 目标 repo 有在途改动（脏文件多/刚有提交/分支不像自己起的）→ 换 worktree，别硬派。

## 派完

轮询用 `tide status`（LIVE 标记），细节用 tide-status 技能；要追问 worker 用 tide-ask。

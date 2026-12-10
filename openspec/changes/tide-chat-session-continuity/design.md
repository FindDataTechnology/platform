# Design

## Context

现状两处硬编码 cwd：facet.js 的 `facetChatSessionStore(work) = work/.facet-chat-session.json`（单槽，每 workdir 只记最后一个会话）；tide.mjs ask 的 `work = --cwd ?? REPO`（任务卡按设计不带执行面地址，tide-task-card.js:4）。而 dispatch 时 cwdForTask（tide-run-backlog.mjs:474）明明算出了每个任务的 worker 目录，只在当次运行内用掉、没落台账。

## Goals / Non-Goals

**Goals**
- resume/reattach 全局可查，worktree 零状态残留。
- ask 自动落位任务 worktree，旧任务如实报缺。

**Non-Goals**
- 不改 ACP 协议的 transcript 布局（`~/.claude/projects/<cwd>/` 是 claude 侧的，碰不得；我们的 store 只记「哪个 workdir 对应哪个 sessionId」）。
- 不做多会话历史（每 workdir 仍是「最后会话」单槽——够用；历史会话按 task 台账查，不是 chat 的职责）。

## Decisions

**D1：store = `~/.facet/chat-sessions.json`，key = 规范化 workdir。** 规范化（realpath + 小写敏感性按平台）避免同一目录的不同写法劈成两条。写失败 best-effort（沿用现有 try/catch 姿态），读失败按「无记录」处理。

**D2：runCwd 落台账 task 记录。** createTask 时注入（cross-repo 场景用 cwdForTask 的 per-task 解析结果），ask 读它。旧任务（字段缺失）→ ask 报错要求 `--cwd`，不猜。

**D3：迁移 = 读时回退。** 解析时若全局 store 无该 workdir 条目、而 cwd 内旧文件存在 → 读旧文件、写全局、返回。一次性、幂等，不批量搬家脚本（lazy：谁先碰谁迁）。

**D4：worktree 清理不自动删旧文件**（用户可能手改过），迁移后旧文件留着无害——README/技能里说明即可。

## Risks / Trade-offs

- [~/.facet 全局 store 被多 workdir 撑大] → 每 workdir 一行 JSON，KB 级，可忽略。
- [normalize 把大小写不敏感平台的两个目录合一] → macOS/Windows 大小写不敏感是现实，回退用 realpath 已消掉大多数歧义；真歧义场景（同一路径两种写法）本就是同一目录。
- [claude transcript 仍在 ~/.claude/projects/<cwd>/] → 不变；我们的 store 只是让「该去哪个 cwd」可解析，transcript 命中条件（同 cwd 同 sid）本就满足。

## Migration Plan

1. facet.js store 迁移（读时回退）。
2. task 记录加 runCwd（新任务即带）。
3. ask 用 runCwd；旧任务报错路径。
4. 技能面：tide-ask 删「去 worker 的 cwd」兜底段（tide-env-gated-round 的 skills 任务同批）。
5. 收口：validate → archive。

## Open Questions

无。
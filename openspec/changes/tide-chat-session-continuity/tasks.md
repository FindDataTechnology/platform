# Tasks

## 1. store 迁移（facet.js）

- [ ] 1.1 `facetChatSessionStore` 迁到 `~/.facet/chat-sessions.json`，key = 规范化 workdir（realpath）；resolveChatSessionId / persistChatSessionId 改用全局 store
- [ ] 1.2 读时回退：全局无条目而 cwd 内旧 `.facet-chat-session.json` 存在 → 读旧、写全局、返回（幂等，迁移不丢 sid）
- [ ] 1.3 单测：同 workdir 两种写法命中同一条目；迁移后 worktree 内不再产生状态文件

## 2. runCwd 落台账（ask 落位）

- [ ] 2.1 task 记录新增 runCwd 字段（createTask 注入，cross-repo 用 cwdForTask 的 per-task 解析结果）；task-engine 持久化兼容旧记录
- [ ] 2.2 `tide ask` 用任务的 runCwd 起会话；无 runCwd 的旧任务报错并提示 `--cwd`，不静默落 REPO
- [ ] 2.3 `tide show <taskId>` 显示 runCwd（可发现性）

## 3. 技能面（并入 skills-alignment change，不在本 change 重复改）

- [ ] 3.1 tide-status 技能 gate 表补第四态 env_gated_pending；tide-ask 技能删「去 worker 的 cwd 用 facet chat --resume last」兜底段（改由台账自动落位）。两项都记在 skills-alignment 的 tasks，env-gated-round 与本 change 只引用

## 4. 验收（真链路）

- [ ] 4.1 真跑：worktree 里 `facet chat --pack … --json` 开会话 → 任意目录 `--resume last --work <worktree>` 续接命中（同 sid）；`tide ask <taskId>` 续问落在任务 worktree、无需 --cwd
- [ ] 4.2 旧任务（无 runCwd）ask 报缺并给 --cwd 提示，非静默错误目录
- [ ] 4.3 `openspec validate tide-chat-session-continuity --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- `~/.facet/chat-sessions.json` 进 facet-tide 公开包的闭包检查（build-facet-tide.mjs）
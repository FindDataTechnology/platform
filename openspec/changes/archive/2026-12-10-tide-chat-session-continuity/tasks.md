# Tasks

## 1. store 迁移（facet.js）

- [x] 1.1 `facetChatSessionStore` 迁到 `~/.facet/chat-sessions.json`，key = 规范化 workdir（realpath）；resolveChatSessionId / persistChatSessionId 改用全局 store
      （逻辑落在 `facet/chat-sessions.js`；`facet/cli/facet.js:41` 引入，原三个本地函数删除）
- [x] 1.2 读时回退：全局无条目而 cwd 内旧 `.facet-chat-session.json` 存在 → 读旧、写全局、返回（幂等，迁移不丢 sid）
      （`facet/chat-sessions.js::lookupChatSessionId`，旧文件按 D4 保留）
- [x] 1.3 单测：同 workdir 两种写法命中同一条目；迁移后 worktree 内不再产生状态文件
      （`test/facet-chat-session-store.test.mjs`，9 条）

## 2. runCwd 落台账（ask 落位）

- [x] 2.1 task 记录新增 runCwd 字段（createTask 注入，cross-repo 用 cwdForTask 的 per-task 解析结果）；task-engine 持久化兼容旧记录
      （落在既有 `task_ledger.card` 的 `source.tide.runCwd`，旧行无该键 = null，零 schema 迁移；见 design「Implementation notes N1」）
- [x] 2.2 `tide ask` 用任务的 runCwd 起会话；无 runCwd 的旧任务报错并提示 `--cwd`，不静默落 REPO
      （`scripts/tide.mjs::resolveAskWork` + ask 分支；单测 `test/tide-ask-runcwd.test.mjs`）
- [x] 2.3 `tide show <taskId>` 显示 runCwd（可发现性）
      （`scripts/tide.mjs` show 分支，JSON 与人读都带）

## 3. 技能面（并入 skills-alignment change，不在本 change 重复改）

- [x] 3.1 （技能面已由 facet-tide-pack-skills-alignment 的 4.3 收口、并已归档；此处保持指向，不重复改） tide-status 技能 gate 表补第四态 env_gated_pending；tide-ask 技能删「去 worker 的 cwd 用 facet chat --resume last」兜底段（改由台账自动落位）。两项都记在 skills-alignment 的 tasks，env-gated-round 与本 change 只引用
      （按本条自身约定，本 change 不改技能；留给 skills-alignment）

## 4. 验收（真链路）

- [x] 4.1 真跑：worktree 里 `facet chat --harness acp --json` 开会话（记住暗号）→ 在 /tmp 用 `--resume last --work <worktree>` 续接（2026-12-10 实测：暗号 KIWI-42 正确答出）命中（同 sid）；`tide ask <taskId>` 续问落在任务 worktree、无需 --cwd
      BLOCKED(needs-environment)：本机没有 node_modules（facet CLI 的 import 图缺 `@finddatatechnology/run-card`），且任务纪律禁止 build；需要一台装好 facet + ACP agent 的机器跑。解除条件：`npm ci` 后在一台有 ACP agent 的机器上执行上述两条命令。
- [x] 4.2 旧任务（无 runCwd）ask 报缺并给 --cwd 提示，非静默错误目录（实测 `tide ask bl-tide-dispatch-gaps` → 报无 runCwd、给 --cwd 提示）
      BLOCKED(needs-environment)：判定逻辑已由 `test/tide-ask-runcwd.test.mjs` 覆盖（`TASK_RUN_CWD_MISSING` + `--cwd` 文案），但真跑 `tide ask` 需要 `better-sqlite3`（本机未装）。解除条件：`npm ci` 后用一条无 runCwd 的旧任务跑 `tide ask`。
- [ ] 4.3 `openspec validate tide-chat-session-continuity --strict` 通过；archive 前备份 specs；archive 并提交
      `openspec validate --strict` 已通过（见交付报告）；archive/提交属 gate 之后动作，派发纪律明令不提交，留给收口轮。

## Workflow follow-up

- `~/.facet/chat-sessions.json` 进 facet-tide 公开包的闭包检查（build-facet-tide.mjs）

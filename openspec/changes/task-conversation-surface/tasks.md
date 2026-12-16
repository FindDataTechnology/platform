# Tasks: task-conversation-surface

## 1. 回退路径（replier）

- [x] 1.1 `facet/task-thread-replier.js`: 抽出 `runThreadTurnCli`（现有实现原样）+
  新增 `buildTaskContextPrompt({task, events, text, maxEvents=10})`（纯函数：
   卡字段摘要 + 最近事件 ≤10 条截断 + 用户消息；空事件/无 acceptance 有确定输出）+
   `runThreadTurn` 改三分支判定（CLI → hosted → work_missing 双路径 reason）。
  hosted 分支调用注入的 `runHostedTurn({task, events, text, prompt})`，其结果形状
  归一为 `{ok,text,meta:{path:"hosted",sessionId}}`。
  验收：`node --test facet/task-thread-replier.test.mjs`
  验证：8/8 绿；inline 负例——hosted 成功→meta.path=hosted、no_provider 透传、throw→session_failed、
  无会话→no_worker_session 且 hosted 零调用、双不可用→work_missing 且 reason 双点名。
- [ ] 1.2 `facet/task-thread-replier.test.mjs`: 加 prompt 构造边界三例（空事件、
  长事件截断、无 acceptance）+ hosted 分支两例（seam 成功→ok path=hosted；
  seam 返回错误→session_failed）。
  验收：`node --test facet/task-thread-replier.test.mjs`

## 2. hosted seam 生产实现

- [ ] 2.1 `facet/index.js`: 构造 `createHostedTurn`（读 env provider
  `LLM_BASE_URL`/`LLM_API_KEY`；缺任一则 seam 恒 `{ok:false,code:"no_provider"}`），
  作为 `runHostedTurn` 注入 `registerTaskThreadRoutes`。回合实现复用
  `packages/facet-kernel/src/session.js` 的 `createSession`（与 session-routes 同源），
  timeout 180s，stop 后关闭。
  验收：`node --test facet/task-thread-routes.test.mjs`（注入 seam 的用例）
- [ ] 2.2 `facet/task-thread-routes.js`: `runHostedTurn` 参数透传到 replier 调用；
  hosted 回退失败时落 system 行（code=session_failed/no_provider），成功落 ai 行。
  验收：`node --test facet/task-thread-routes.test.mjs` 新增一例：runCwd 不存在 +
  hosted seam stub 成功 → ai 行落库且 meta.path=hosted

## 3. 文档与规格

- [ ] 3.1 `openspec/specs/task-conversation/spec.md`（paas 仓）：按本 change 的 delta
  MODIFIED 段更新「AI 回合」要求（archive/sync 时应用；本卡只负责在 delta 与实现
  之间对齐——若 paas 主 spec 需要在同 PR 预置，由 steward 合并时一并落）。

## 4. 验收（真机）

- [ ] 4.1 本机起 broker（127.0.0.1:3156），对一张 runCwd 不存在的卡发带 reply 消息：
  - 有 provider（FACET_LLM_SELF 或 env LLM_*）→ 线程出现 kind:ai；
  - 无 provider → 线程出现 system code=no_provider（且不再出现 work_missing）。
  验收：`command-succeeds` 跑 `node scripts/probe-thread-fallback.mjs --base http://127.0.0.1:3156 --task <id>`
  （探针脚本随本 change 落 `scripts/`，断言 ai 行或 no_provider 行出现且 work_missing 不出现）

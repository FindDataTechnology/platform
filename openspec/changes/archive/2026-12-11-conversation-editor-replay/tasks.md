# Tasks

## 1. Spike：dsh 历史注入可行性（gate） ✅ DONE

- [x] 1.1 构造实验：新建 dsh session → 注入 2 轮历史（user/assistant 各一对）→ 提问「上一条我说了什么？」→ 验证回复体现前缀上下文 — **verify**: 实验脚本 + 输出证据落 `notes/2026-12-11-dsh-history-injection-spike.md`；结论 **NO**
- [x] 1.2 按 spike 结论定范围：**no** → 任务 4 降级为「仅 facet kernel session」，壹座路径在本 change 标 **BLOCKED** 并在 change 里记录原因「依赖 dsh 历史注入能力」 — **verify**: design Open Questions 更新为结论；tasks 范围同步

## 2. kernel fork 契约 ✅

- [x] 2.1 `packages/facet-kernel/src/session.js` 增 `forkSession(sessionId, fromTurnId)` 契约：返回新 session 句柄 + 前缀历史 + lineage `{forkedFrom: {sessionId, turnId}}`；不支持历史注入的适配器返回结构化「不支持」 — **verify**: 契约单测（假适配器）：支持路径前缀完整、不支持路径 fail-closed（不返回空会话）
  - 实现：`session.js:281` `forkSession`（双签名：`(turnId)` / `(sessionId, turnId)`，后者校验 handle 身份，不匹配抛 `SESSION_MISMATCH`）；`session.js:307` `forkFromHistory`（能力检查在前、查 turn 在后——fail-closed，不 spawn 适配器）；`session.js:366` `forkedHandle`（自有 history，可再 fork）；投影纯函数 `session.js:442` `projectForkTurns` / `session.js:461` `projectForkResult`。
  - 前缀语义：`sourceHistory.slice(0, forkIndex)` — 被 fork 轮**不进**前缀（它是编辑对象，不是上下文）；`original` 取紧随其后的 assistant 轮。
  - 成功返回带 **`ok: true`**（旧实现缺该字段，路由 `if (!result.ok)` 把成功全判失败——由 4.1 路由测试抓出）。
  - 命令：`node --test packages/facet-kernel/src/session.test.js` → `ℹ pass 36  ℹ fail 0`（含 `2.1 forkSession(sessionId, turnId)`、`SESSION_MISMATCH` 拒绝、fail-closed 不 spawn、forked handle 自有 history + 一次模型调用 + 链式 fork、两个投影函数）。
- [x] 2.2 dsh 适配器实现：**标记为不支持**，返回结构化错误 `{ok: false, reason: "history_injection_not_supported"}` — **verify**: 单测断言返回结构化错误而非空会话
  - 实现：`packages/facet-kernel/src/dsh.js:251` 显式 `forkSession`，不启动 runtime，返回 `{ok:false, reason:"history_injection_not_supported", capability:"historyInjection"}`（注释挂着 spike 结论）。
  - kernel 端到端也走不通：`session.test.js` 断言 dsh kernel 级 fork 返回同一结构化拒绝且**无会话产出**。

## 3. chat-kit 组件（两宿主单源）

- [x] 3.1 `ForkableTurn`：轮 wrapper，hover/菜单出现「从此处重来」；无 Router 上下文可渲染，跳转能力经 props 注入（缺省无动作） — **verify**: RTL 测试：hover 出入口、点击回调触发、无 Router 渲染不炸
  - 实现：`packages/chat-kit/src/ForkableTurn.tsx:43`；状态机抽成纯函数 `packages/chat-kit/src/fork-replay.ts:66` `forkEntryState({hovered,focused,disabled,hasHandler})` → `{revealed, enabled}`（disabled 仍 reveal 但禁用；无 handler 不 reveal）。`alwaysReveal` 供触屏宿主；wrapper `tabIndex` 让键盘用户也能走到按钮。
  - 测试：`node --test packages/chat-kit/test/fork-replay.test.mjs` → `ℹ pass 9  ℹ fail 0`；SSR 渲染 `CHAT_KIT_ESBUILD=… CHAT_KIT_REACT_ROOT=… node --test packages/chat-kit/test/fork-components.test.mjs` → `ℹ pass 1  ℹ fail 0`（无 Router 上下文渲染不炸、未 hover 不 reveal、disabled 时 reveal 但按钮 disabled）。
  - 说明：本机无 jsdom/@testing-library（仓库根无 node_modules），RTL 以「纯逻辑 node --test + react-dom/server SSR」等价实现；该 SSR 用例在 CI（有 web/node_modules）真跑，本地靠 env 注入全局 tree 真跑。
- [x] 3.2 `VersionToggle`：原版本/新版本切换（受控 props：原轮/新轮 id + 当前显示） — **verify**: RTL 测试：切换回调、两版本内容可分别渲染
  - 实现：`packages/chat-kit/src/VersionToggle.tsx:35`，受控 `{originalTurnId, replacementTurnId, active, onChange}`，两版本齐全才渲染（`return null`），`role="group"` + `aria-pressed`；选项/可见性纯函数 `fork-replay.ts:105` `versionChoices`、`:115` `versionState`、`:125` `isReplacementTurn`。
  - 测试：同上两个文件（`versionState` 不完整 pair 不渲染、`onChange` 收到点中的版本）。
- [ ] 3.3 版本 bump chat-kit（minor，0.1.x → 0.2.0）+ 两宿主引用升级 — **verify**: 两宿主 build 过；chat-kit 自身测试绿
  - **BLOCKED**：仓内 gate `packages/chat-kit/test/consumer.test.mjs` 钉死 `packages/chat-kit/package.json.version == web/package-lock.json → node_modules/@finddatatechnology/chat-kit.version` 且 `web/package.json` 声明 `^<version>`；而 registry 上 `@finddatatechnology/chat-kit` 只有 `0.0.0-stage / 0.1.0 / 0.1.1 / 0.1.3`（`npm view` 实测），**0.2.0 未发布**。手改 range/lock 会让 `npm ci` 与 consumer gate 同时红。
  - 本期处置：`version` 保持 `0.1.3`，仅改 `description`（新组件是源码级新增，facet 经 vite alias 直接吃 `packages/chat-kit/src`，不依赖发布）。
  - 解除条件：发布 `@finddatatechnology/chat-kit@0.2.0` → 同步改 `packages/chat-kit/package.json`、`web/package.json`（`^0.2.0`）、`web/package-lock.json`（version/resolved/integrity）；「两宿主 build 过」本机禁 build，由 CI 判定。
  - 2026-12-11 复核（仍未解除，附定量证据）：
    - `npm view @finddatatechnology/chat-kit versions --json` → `["0.0.0-stage","0.1.0","0.1.1","0.1.3"]`，**无 0.2.0**。
    - 发布通道决定顺序：`.github/workflows/chat-kit-publish.yml:25` 由 `tags: ["chat-kit-v*"]` 触发，`:19-20` 写明「bump `packages/chat-kit/package.json` → commit → 打 tag → push」——tarball 只在 tag 之后存在，`web/package-lock.json:786-794` 要的 `resolved` + `integrity` 只能发布后从 registry 取。编一个 sha512 会让 `npm ci` 404 且等于伪造证据。
    - 「两宿主引用」实际只有一处：`facet/web/package.json` **没有** `@finddatatechnology/chat-kit` 依赖——它经 `facet/web/vite.config.ts:42-45` 的 alias 直吃 `packages/chat-kit/src`（源码单源）。给 facet/web 再加依赖 = 同包双源，反而不该做。
    - 结论：BLOCKED 保持不变。三处版本改动（package.json / web deps / lock 的 version+resolved+integrity）应在 `chat-kit-v0.2.0` 发布后作为一个原子提交落下，`node --test packages/chat-kit/test/consumer.test.mjs` 是它的红绿闸。
    - chat-kit 自身测试（bump 的前置条件，现版本 0.1.3）：`node --test packages/chat-kit/test/` → `ℹ tests 29  ℹ pass 19  ℹ fail 0  ℹ skipped 10`（跳过的 10 条是渲染用例，本机缺 esbuild/web 依赖，CI 跑；含 consumer gate 两条已绿）。

## 4. facet hosted 接线（仅 kernel session 路径）✅

- [x] 4.1 `facet/session-routes.js` 增 `POST /api/session/:id/fork`（body: `{fromTurnId}`）：走 kernel `forkSession`，返回新 sessionId + lineage — **verify**: 路由测试：fork 后原 session 快照不变、新 session 存在、lineage 正确
  - 实现：`facet/session-routes.js:591` 起的 handler：404 `NO_SESSION`（跨用户/已关闭）→ 409 `TURN_BUSY` → 400 `INVALID_FORK` → 400 `FORK_UNSUPPORTED` → 400 `FORK_ADAPTER_UNSUPPORTED`（适配器不支持）→ 201 契约体 `{id, lineage, turns, forkedTurn, original}`（`projectForkResult`）；`TURN_NOT_FOUND` 404、`SESSION_MISMATCH` 400。
  - fork 的 id 先生成再传给 kernel（`forkSession(fromTurnId, {sessionId: newId})`）：否则 kernel 自己再造一个 id，路由把**活的**会话挂在一个它不认识的 id 下（6.1 e2e 抓出）。
  - `done` 帧新增 `turnId`（`session-routes.js:573`）：客户端只拿得到自己生成的乐观 id，没有这个字段 fork 按钮永远只会发一个服务端没见过的 id。
  - 客户端：`facet/web/src/lib/conversation-client.ts:961` `fork(fromTurnId)`（无 sessionId → 本地 `NO_SESSION` 不发请求；空 turnId → `INVALID_FORK`；畸形 201 → `FORK_MALFORMED`；适配器拒绝保持原 session）+ `:1015` `showVersion`；失败映射 `FORK_ADAPTER_UNSUPPORTED|FORK_UNSUPPORTED|INVALID_FORK|TURN_NOT_FOUND` → `endpoint-error`（必须排在 404/`NO_SESSION` 之前）。
  - 命令：`node --test facet/session-routes.test.mjs` → `ℹ pass 15  ℹ fail 0`（用例 `:469`、`:527`、以及 6.1 的 `:549`）；`node --test facet/web/src/lib/fork-replay.test.mjs` → `ℹ pass 16  ℹ fail 0`（`:316` 断言 done 帧的 turnId 才是切点）；`node --test scripts/test-facet-conversation-client.mjs` → `ℹ pass 47  ℹ fail 0`（无回归）。
  - 本地环境：该机没有 `node_modules`（8GB，禁 install）。路由套件要 `express` 与 `@deepseek-ai/dsh-sdk-client`（都在根 `package.json`，CI 会装），本地用一次性软链/桩代跑，`node_modules` 已 gitignore；无桩时该文件在 import 处直接 `ERR_MODULE_NOT_FOUND`，与代码无关。
- [x] 4.2 `ConversationTranscript` 接入 ForkableTurn（轮级入口）+ fork 后把被 fork 轮输入预填进 composer + VersionToggle 在重跑后出现 — **verify**: 组件测试：fork 回调→composer 预填；重跑→toggle 出现
  - 实现：`facet/web/src/ConversationTranscript.tsx:74` 行决策来自 `transcriptRows(snapshot, {canFork})`（纯函数 `facet/web/src/lib/fork-replay.ts:212`），组件只做机械映射：user 行 → `ForkableTurn`（`onFork` 缺省时 `forkable:false`，不出现死控件）；assistant 行 → `VersionToggle`（有 toggle 才渲染）+ 按激活版本换文本（`textOverride`，只换显示、不重写已存轮次）。
  - composer 预填：`ConversationTranscript.tsx:298` `forkAt()` → `client.fork(turnId)` 成功后 `setDraft(result.prefill)`；**不自动发送**。失败不吞——fold 落到 `snapshot.failure`，由窗口的失败态渲染。
  - lineage 读面：`ConversationTranscript.tsx:138` `ForkLineageNote`（`data-forked-from` / `data-forked-turn` 带出来源），轮次由 `forkedRoundNumber` 算。
  - 二次确认：用 `ForkableTurn` 的 `hint`（按钮 tooltip「新开会话，保留这一轮之前的历史；原会话不变。」）代替阻塞式 modal——一处说明，避免每轮弹窗。
  - lineage 轮次（2026-12-11 修）：banner 的「第 N 轮」按 i18n `forkedFromBanner` 的 `{{turn}}` 是**源会话被 fork 的轮次**，在 fork 落账时由「前缀 user 轮数 + 1」固定进 `replay.roundNumber`（`fork-replay.ts:141` `forkedSnapshot`、`:235` `forkedRoundNumber` 只读固定值）。旧实现返回「当前快照 user 轮数」，fork 第 2 轮显示第 1 轮、重跑后漂成第 2 轮——与 spec「来自 <会话名> 第 N 轮」不符。
  - 测试：`node --test facet/web/src/lib/fork-replay.test.mjs` 的 4.2 用例（`forkable` 只在宿主注入了能力时为真；toggle 只属于重跑后的那条回复、前缀回复恒为 null；切到原版只改渲染文本、存的新回答还在；prefill 留在 composer、turns 长度不变；fork 第 2 轮 banner=2 且重跑后仍为 2、空前缀 fork 第 1 轮 banner=1）。红绿对照：回退实现 → `ℹ pass 14  ℹ fail 3`（roundNumber 三条断言），恢复 → `ℹ pass 17  ℹ fail 0`。

## 5. 壹座接线 — **5.2/5.3 BLOCKED: 依赖 dsh 历史注入能力；5.1 数据模型已落**

- [x] 5.1 `chat-history` session 记录增 `forkedFrom`（JSON + 索引列，无破坏性迁移） — **verify**: 迁移测试：旧记录无损；新记录字段可查
  - 实现：迁移 **v155**（`db.js:2078`）：`chat_sessions` 增 `forked_from TEXT`（JSON，权威）、`forked_from_session TEXT`（可索引副本），并在 `apply()` 里以 `migrationTableExists(handle,"chat_sessions")` 守卫建 `idx_chat_sessions_forked_from`（旧 ledger 无此表时跳过，否则 CREATE INDEX 会拖垮整库）。纯逻辑抽在 `lib/chat-session-lineage.js`：`normalizeForkPoint` 一个归一化 + `serializeForkedFrom` / `parseForkedFrom` / `forkedFromSessionId` 三个投影，fail-closed（空/半截 lineage 写 NULL，不写「来自虚无」）。
  - 写入：`db.js:2319` `upsertSession(…, forkedFrom = null)` 双列 `COALESCE` 写一次（`forked_from = COALESCE(chat_sessions.forked_from, excluded.forked_from)`，与 workspace/project_id 同一纪律）；`chat-history.js:144` `createSession(id, owner, forkedFrom)` 与 `:167` `recordMessage(…, forkedFrom)` 两个建行入口都透传。**没有生产者**（fork 执行本身是 5.2/5.3，被 dsh 卡住）——这是 schema 先行，不是假功能。
  - 读面：`db.js:2477` `listChatSessions` 增 `s.forked_from AS forkedFrom`、`db.js:2524` `getSessionMeta` 同字段；`chat-history.js:326` `listSessions`（`:347` 映射）与 `:272` `liveSessionRow`（`:288` 映射） 都输出 `forkedFrom` 解析后的 `{sessionId, turnId} | null`（每行同形）；共享类型 `packages/core/src/types/ws.ts:502` `SessionMeta.forkedFrom`。
  - 命令（本机 8GB 无 node_modules，`better-sqlite3` 是原生模块不装）：
    - `node --test test/chat-session-forked-from.test.mjs` → `ℹ pass 7  ℹ fail 0`。这条**不 import db.js**：拿 `lib/chat-session-lineage.js` 的 SQL 在**真 SQLite** 上跑（有 better-sqlite3 用它，没有则用 Node 内建 `node:sqlite`），断言「pre-v155 行逐列不变 + 新列读 NULL」「fork 行的来源可查且 `EXPLAIN QUERY PLAN` 走索引」「跑两遍在 ADD COLUMN 守卫下无操作」。
    - `node --test test/chat-session-forked-from-store.test.mjs` → 本机 6 条 `skipped`（原因写明缺 better-sqlite3）；用一次性 gitignored 桩（`node_modules/better-sqlite3` → node:sqlite 适配、`yongyi-client` 两函数空桩）在本机真跑 → `ℹ pass 6  ℹ fail 0`，`[db] applied migration v155` 出现在输出里；桩已删除，CI 用真驱动跑同一文件。
    - 红绿对照：清空迁移语句 → `pass 4 / fail 3`；删掉 `upsertSession` 的两列 → `pass 6 / fail 1`；把 `serializeForkedFrom(forkedFrom)` 写死 null → store 套件 `pass 3 / fail 3`；恢复 → 全绿。
    - 迁移链与回归：`node scripts/check-migrations.mjs` → `迁移链健康：v1 → v155，91 条，无洞、无倒退、>= 基线 153`（rc=0）；`node --test test/migration-unique-version.test.mjs` → `pass 2`；`node --test scripts/test-migration-add-column-guard.mjs` → `pass 3`；`node --test scripts/test-legacy-table-migration.mjs` → `pass 2`；`node --test scripts/test-db-migration-compacted-ledger.mjs` → `pass 3`；`node --test scripts/test-chat-history-pin.mjs` → `pass 6`；`node --test scripts/test-chat-history-workspace-stamp.mjs` → `pass 6`（后四条用同一批一次性桩跑，注释里已说明）。
- [ ] 5.2 `ChatPage` 轮级 fork 入口（复用 chat-kit ForkableTurn）+ fork 会话的 lineage 显示（列表副行 + 对话头「来自 <会话> 第 N 轮」） — **verify**: 页面测试：fork 后列表出现来源行；点来源跳回原会话
  - **BLOCKED（2026-12-11 判定，非工期）**：验收要求「fork 后列表出现来源行」——但 壹座 没有任何能产生 fork 的路径：`packages/facet-kernel/src/dsh.js:252` 的 `forkSession` 显式返回 `{ok:false, reason:"history_injection_not_supported"}`，5.3 同因阻塞。此时渲染入口 = 点不动的死控件，与本 change design D1 备选「先写 UI 再补底层」被否的理由（「UI 在无 payload 时是假功能」）直接冲突；要凑绿只能先往 `chat_sessions` 手插一条 `forked_from` 再断言列表——那是**自造数据证明自己**，不是页面测试。
  - 已经就位的地基：5.1 的读面（`listSessions`/`getSessionMeta` 的 `forkedFrom` + `SessionMeta` 类型）就是这一项要消费的 payload；`packages/chat-kit/src/ForkableTurn.tsx` 已有 `onFork` 缺省即不渲染的契约（4.2 在 facet 侧验证过）。
  - 解除条件（任一）：① dsh 暴露可 seed 前缀的建会话通道（spike 的解除条件）；② 调度侧明确接受 spike 备忘录 §Risk Mitigation 的降级形态「入口照渲染，点击提示需 dsh 升级」——那是产品决定，需在 tasks 里改写 5.2 的验收，不由实施岗自裁。
- [ ] 5.3 编辑重跑走既有 prompt 通道（不重放前缀） — **verify**: 用例断言：fork 重跑只产生 1 次模型请求（前缀轮 0 次）

> 5.x 现状（2026-12-11 复核）：**5.1 已完成**（schema + 读面 + 迁移测试，见上）。**5.2/5.3 仍 BLOCKED**：spike 结论 dsh **NO**（`notes/2026-12-11-dsh-history-injection-spike.md`：SDK 只有 `prompt()` 与 `session/resume`，无「新会话 + seed history」wire method；`Session.create(id, seed, …)` 是 runtime 内部）。解除条件：dsh 暴露可 seed 前缀的建会话通道，或 壹座 换到支持历史注入的适配器。

## 6. e2e 与收口

- [x] 6.1 一条完整 e2e：fork 第 N 轮 → 编辑 → 重跑 → 对照切换 → 原会话未变（facet kernel session 路径） — **verify**: e2e 绿；原会话逐字节不变
  - 位置：`facet/session-routes.test.mjs`（`6.1 fork at turn 2 → edit → rerun…`），跑的是**真链路**：express 路由 → 真 kernel session（`createSession`）→ 适配器契约 → SSE → 下一个请求；只有模型是脚本化的。
  - 断言：`done` 帧带服务端 turnId；fork 201 的 prefix 是「第一问 / 答:第一问」（被 fork 轮不在前缀）；`original.text` = 被替换的回复；适配器 `forkSession` 收到的 seed 正是该前缀、绑定的是新会话 id；编辑重跑只多 **1 次**模型调用（`prompts == ["第一问","第二问","改过的问法"]`，前缀 0 次重放）；`historyOf(source)` 在 fork 前后**字符串相等**，且源会话还能继续 turn。
  - 命令：`node --test facet/session-routes.test.mjs` → `ℹ pass 15  ℹ fail 0`。
- [ ] 6.2 `openspec validate conversation-editor-replay --strict` + 归档；主 specs 增 `conversation-fork-replay` — **verify**: 退出码 0；archived 目录存在
  - validate **已过**：`openspec validate conversation-editor-replay --strict` → `Change 'conversation-editor-replay' is valid`，`exit=0`。
  - 归档**未做**（故不打勾）：`openspec archive` 会把 change 移出 `openspec/changes/conversation-editor-replay/` 并在 `openspec/specs/conversation-fork-replay/spec.md` 新建主 spec，两处都在本轮允许改动的文件清单之外；且本 change 的结算由 tide gate 完成，归档时机应在 gate 之后。解除条件：gate 结算后执行 `openspec archive conversation-editor-replay --yes`（按仓库惯例落 `openspec/changes/archive/2026-12-11-conversation-editor-replay/`）。

## Workflow follow-up

- 任务 1 的 spike 结论决定本 change 范围，先于一切实现；BLOCKED 标注用「依赖 dsh 历史注入」句话写清。
- chat-kit 版本 bump 后，11.6/11.7 的 component 迁移直接吃新版本，避免二次返工。

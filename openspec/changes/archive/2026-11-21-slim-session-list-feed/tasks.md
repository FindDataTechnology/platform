# Tasks — slim-session-list-feed

## 1. 前置核查（过滤边界必须先钉死）

- [ ] 1.1 核验**全部**自动化会话 id 前缀：`cron-`（排期/轮转/集群成员）、
      `task-`（a2a 委托）之外是否还有第三种。逐个 grep 铸造点：
      `nextCronSessionId`、`roundChildSessionId`、`memberSessionId`、
      `runA2aRemoteTurn`、`cron.js` 的 `sessionId: cron-${id}`
- [ ] 1.2 核验机器人生成的会话（bots 房间/频道）用什么 id 前缀——若也是
      `cron-`/`task-` 则一并归入；若是别的前缀，明确记录为“仍然显示”的刻意决定
- [ ] 1.3 核验 `mp.js:65`（按 id 反查标题）与 `sandbox.js`（演示沙箱清理）
      确实需要全量：读代码确认传参处不受过滤影响
- [ ] 1.4 核验任务页 / 舰队页 / 智语页均不依赖 `sessions` 广播列出自动化执行
      （分别读 `TasksPage`、fleet 页、`zhiyu` 页的数据来源）

## 2. 数据层过滤

- [ ] 2.1 `db.js` `listChatSessions(scope)` 支持 `scope.excludeAutomated`，
      SQL 侧用 `NOT (id LIKE 'cron-%' OR id LIKE 'task-%')`
- [ ] 2.2 谓词抽成具名常量/函数（前缀清单单点定义，便于 1.1 的测试与将来扩展）
- [ ] 2.3 `chat-history.js` `listSessions(scope)` 透传该字段；不得改变默认行为
      （不传 = 全量）

## 3. 当前会话例外

- [ ] 3.1 `listSessions`：过滤后若 live session 不在结果里，补回一行
      （复用既有“补内存当前会话”的代码路径，不要新开分支）
- [ ] 3.2 `server/ws.js` 三处 emit 点：发帧前若 `ws.viewedSession` 不在列表里，
      用 `getSessionMeta` 补一条（幂等；查不到则不加，行为同今日）
- [ ] 3.3 `server/context.js` `broadcastSessions`：同上（它是每轮刷新的主路径，
      **必须**有，否则看任务会话时侧栏每轮把它抹掉）

## 4. emit 点接线

- [ ] 4.1 `server/ws.js:356`（连接首帧）启用过滤
- [ ] 4.2 `server/ws.js:434`（会话同步）启用过滤
- [ ] 4.3 `server/ws.js:1121`（`list_sessions` 应答）启用过滤
- [ ] 4.4 `server/cron-runner.js:1367/1928/2244` 三处广播前取列表时启用过滤
- [ ] 4.5 `server/routes/chat-history.js:34` REST 列表启用过滤（与界面语义一致）
- [ ] 4.6 `server/routes/mp.js:65`、`server/sandbox.js` **不启用**（加一行注释
      说明为什么，防止后人来“统一”）

## 5. 测试

- [ ] 5.1 单测：`listChatSessions({excludeAutomated:true})` 排除 `cron-`/`task-`、
      保留 UUID，且不影响不带该字段的调用
- [ ] 5.2 单测：前缀清单测试——把当前已知自动化前缀写成表，任何新增前缀
      若未登记则该测试提示补齐
- [ ] 5.3 单测：`listSessions` 在 live session 是 `cron-` 会话时把它补回
- [ ] 5.4 e2e：连接后首帧 `sessions` 不含 `cron-`/`task-` 行；
      发送 `switch_session` 到某 `cron-` 会话后，该行出现在列表且标题可解析
- [ ] 5.5 e2e：连续触发两次会话列表刷新，断言第二次帧大小与第一次同量级
      （回归 proposal 里“排期连跑不推高负载”的判据）

## 6. 验收

- [ ] 6.1 真机：本机 5,600 行库上量一次冷开的 `sessions` 帧大小
      （改前 3×1.65 MB → 改后基线记录进 evidence）
- [ ] 6.2 真机：从任务页打开一次排期执行，确认顶栏有标题、侧栏该行高亮、
      下一轮广播后**行仍在**
- [ ] 6.3 真机：人工对话的侧栏分组、搜索、最近列表、右键菜单全部照常
- [ ] 6.4 `openspec validate slim-session-list-feed --strict` 通过

## 归档豁免

归档豁免：2026-11-21 归档时任务正文未随实施回勾，未逐条复核；行为证据见归档提交 07c3a17e3

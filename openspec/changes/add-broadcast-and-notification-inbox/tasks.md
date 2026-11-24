# Tasks

## 1. 数据模型与受众解析（P1）

- [x] 1.1 DB 迁移：`broadcasts`（id, actor, audience_json, hit_count, ok_count, fail_count, seq, created_at）与 `notifications`（id, broadcast_id?, recipient_kind, recipient_id, source, ref_json, action_json, title, body, state, created_at, acted_at, acted_by）；`(broadcast_id, recipient_id)` 唯一约束防重复投递
- [x] 1.2 `lib/broadcast-audience.js`：`resolveAudience(selector, identitySource)` 纯函数，支持 `org` / `role` / `userIds` / `all`；`identitySource` 为注入接口，便于单测
- [x] 1.3 单测：四种选择器各自展开正确；未知 kind 结构化拒绝；零点命中如实拒绝（不产生广播记录）
- [x] 1.4 `lib/broadcast-store.js`：广播记录 + 逐人投递分两阶段；部分失败不回滚已成功项；命中/成功/失败三个计数如实落库（7 条测试；测试抓到一个真 bug：`String(null)` 会被当成字面收件人写进库）
- [x] 1.5 `POST /api/broadcast`（admin-gated，**网关侧**）：受众 → 展开 → 落广播记录 → 返回 id/seq/hitCount/okCount/failCount；非管理员 403 且无任何写入，零点命中 400 且不落记录。**实测修正**：受众单位是**邮箱**不是 Logto id（cell、`cells-registry.owner_email`、角色指派全按邮箱），所以整个 id↔email 桥接层被删掉；账本在网关（<DATA_ROOT>/broadcasts.db）因为它是一次部署级动作，cell 里记账别的 cell 看不见。12 条路由测试
- [x] 1.6 Logto 身份源（真机验证：lex-customers=3 人、wire-customers=2 人）；**四个实测坑见记忆 `logto-management-api-four-traps`**：M2M 必须授权 `Logto Management API access` 角色、secret 必须带 `#internal:` 前缀、Management API 返回**裸数组**而非 `{users:[]}`、org 用 id 寻址（`lex-customers` 的 id 是 `hnrbfpgq2717`）
- [x] 1.7 业务角色受众：`role-system` 的角色存在 cell 的 `deployment_config["roles.assignments"]`（`{email: {primary}}`），**不在 Logto**——加 `emailsWithPrimaryRole()` 反查 + `userIdsForEmails()` 桥接；真机验证 `role:legal → 1 人`

## 2. 跨节点分发（P2）

- [x] 2.1 网关新增 `GET /api/broadcast/pending?since=<seq>`（机器面，网关密钥）+ `POST /api/broadcast/:id/receipt`（逐 cell 回执）。回执按 `(broadcast, cell)` upsert 后**重算**总量——增量累加经不起重试。`ok_count` 因此从 0 起、由回执长起来，发出去不等于送到
- [x] 2.2 cell 侧 `lib/broadcast-pull.js`：拉取 → 只保留本 owner 的行 → 落 `notifications` → 推进游标 → 回报回执。游标是 `seq` 不是时间戳（时钟不一致会把差异变成漏收/重收）
- [x] 2.3 拉取挂在 server.js 既有的周期性 tick 旁（**先跑一次再挂表**——cell 按需启动，纯 timer 在频繁滚版的 cell 上永远轮不到）
- [x] 2.4 8 条测试：游标单调；重复拉取不重复插；网关失败保留旧游标；崩在页中重放不重复；**投递失败把游标停在失败那条**（越过它 = 该消息凭空消失）；回执带 cell 身份；无 owner 身份时连问都不问
- [x] 2.5 `server/owner-inbox.js` 追加 `notification` lane（`LANE_IDS` 第 8 项）：只读本 cell `notifications` 表，输出与既有 lane 同形；`/api/inbox` 仍是只读聚合。另有 `GET /api/notifications` + `POST /api/notifications/:id/read`（lane 声明的动作要有落点），两者都 owner-scoped，别人的 id 回 404 与不存在的 id 同形
- [ ] 2.6 三端可见性验收：web InboxPage、小程序 `pages/inbox`、原生客户端均能在现有待办列表里看到通知，**不新增页面、不新增请求**

## 3. agent 消费面（P3）

- [x] 3.1 `server/notify-mcp.js`：stdio + loopback 桥，与 `input-request-mcp.js` 同形；身份由 `NOTIFY_OWNER_EMAIL` 按 per-user profile 注入（dsh-profile 写入），模型不能自报
- [x] 3.2 工具 `notify_inbox_list`：列出未处理通知（可按 source/state 筛选），返回 ref / action / source
- [x] 3.3 工具 `notify_inbox_act`：**不自己执行任何东西**，把通知声明的 action 交给 `lib/notification-action.js`，后者经 `proposeAction` 走平台唯一的准入闸（registry + preflight + mandate + risk tier）。**关键决策修正**：`action` 的形状是 `{actionId, args}` 而不是设计初稿的 `{tool, args}`——平台只有一个带权限校验的工具调用入口（动作闸），自由 tool 名要么绕过它、要么对每条通知都失败。未注册的 actionId 按名字拒绝。read 级立即执行；write/destructive/cost 回来 `pending` 等人批（通知可以开工，不能代替确认）；被拒绝的通知保持 `unread`，不消耗
- [x] 3.4 8 条测试：列表只返回自己的；他人通知不进计数；无 action 的通知按名字拒绝且不消耗；别人的 id 与不存在的 id 同为 404；未注册 action 被拒；write 级不会 execute；无 owner 身份时子进程老实报「未注入」；驱动层只看到本 owner 的行
- [x] 3.5 在 `platform.bundle.json` 注册 `notify`；未挂载它的 agent 行为与引入前一致（bundle 测试 28 条全绿）

## 4. 外部通道（P4，依赖 SMTP/IM 配置）

- [x] 4.1 邮箱通道：`lib/mailer.js`，基于 `node:net` / `node:tls` 手写 SMTP（EHLO / AUTH LOGIN / MAIL FROM / RCPT TO / DATA），不新增依赖。**凭据已到位**：集群里既有 `wire-mail-secrets`（aliyun DirectMail，报信车道一直在用）。实测 465 端口 TLS 可达、握手成功、**真发出一封到 aloys 自己邮箱**（`{ok:true}`）
- [x] 4.1b 未配置时如实返回 `{configured:false, skipped:true}`，绝不假装已发送（5 条测试钉住：未配置不发、握手成功、RCPT 550 报错带码、AUTH 535 报错、非 ASCII 主题按 RFC 2047 编码 + 正文 base64）
- [x] 4.2 IM 通道：**本版不做，并写明原因**。这个构建里没有「用户→通道」索引（`bot_chats` 以 `(bot, chat_key)` 为键、没有 email 列），从库里答不出「这个人的 IM 通道是哪条」。猜是不行的——把通知发进别人的会话是最坏的失败方向。`channels.im = null`，等地址索引落地再接
- [x] 4.3 未绑定/未配置外部通道的收件人：只落收件箱、不报错（4 条测试：未配置=skip 不算失败、通道抛错时通知仍送达且失败如实计入、不命中不收件人时零调用）
- [x] 4.4 邮箱通道的失败隔离沿用既有规则（单收件人失败只记为该收件人的结果）；发送在通知行落盘**之后**，通道失败不影响收件")第

## 5. 唤醒策略（P5）

- [x] 5.1 `wake` 参数：`none`（默认）/ `batch` / `immediate`
- [x] 5.2 `batch`：一次拉取周期内的全部唤醒型广播合并成**一个**回合（测试：两条广播一条回合）；周期内只要有一条 `immediate` 就按 `immediate` 计
- [x] 5.3 唤醒复用既有的手动回合入口 `engine.createManualTask`（委派前端与拍板送达用的是同一条），不是新触发路径。**唤醒排在游标与通知行落盘之后**——否则 agent 被叫醒却看到空收件箱，而那一回合的钱已经花了。没有可运行的岗位时如实跳过并记日志，不凭空造目标
- [x] 5.4 5 条测试：默认不唤醒 0 次；batch 合并成 1 次；**唤醒时行与游标都已落盘**；唤醒钩子失败只报告不重试（通知仍在、游标照常前进）；收件人不含自己时 0 次

> 唤醒计数口径：`batch` 记 1（合并回合），`immediate` 记广播条数。spec 里「唤醒次数等于 agent 收件人数」按**每个 cell 一个 agent 收件人**成立（cell = 一个 owner = 一个 agent 面），所以 cell 内 `immediate` 的条数即唤醒数。

## 6. 真机验收

- [ ] 6.1 按 org 广播一条，验证命中人数与 Logto 该 org 成员数一致
- [ ] 6.2 验证通知在不同 cell 的 owner 各自收到，且各有独立游标
- [ ] 6.3 agent 从通知执行 action，验证权限与直接调用一致、状态回写
- [ ] 6.4 验证默认 `none` 时无 agent 回合被触发（查回合记录为空）

## Workflow follow-up

- 退订/静默：客户量到三位数时再立 change（现在两位数内部客户，不做）
- 小程序端无需额外工作：`pages/inbox/index.tsx` 已在读 `/api/inbox`，通知 lane 并入即生效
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
- [x] 2.6 三端可见性验收。**web 已在真环境走完整路径**（ego-browser + 真身份：通知在待办第 0 位、点「标为已读」后从列表消失，截图取证）。**发现并修掉一处真漂移**：小程序端自己复制了 `/api/inbox` 的类型、又手写 `lanes.flatMap`，所以「通知置顶」在 web/原生生效、在小程序静默失效 —— 改为三端共用 `packages/core` 的 `itemsInBucket` + 共用类型，并新增 `scripts/test-inbox-clients-shared.mjs` 钉住同源约定。小程序/原生**未做真机 UI 走查**（本机无依赖、CI 不查这两端），但三端现在读同一份实现。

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

## 6. 真机验收（2026-11-24 已上产 sha-333749d 并实测）

- [x] 6.1 受众展开对真 Logto 实测：`lex-customers` 解析为其 id `hnrbfpgq2717`、成员 3 人；`wire-customers` 2 人；全量 50 用户。`role:legal` 经 role store 反查得到邮箱再落库
- [x] 6.2 真发一条广播（显式 userIds=自己，不打扰真实客户）：账本 seq=1、hit=1；cell `1da519d4c1c0bf89` 游标推进到 1、`notifications` 落 1 行 unread、回执回灌账本（ok 计数来自回执而非假设）。网关 `/api/broadcast/pending` 带密钥 200 返回已解析收件人、无密钥 401
- [x] 6.3 收件箱 lane 实测：`/api/inbox` 的 notification lane 返回该通知（bucket=waiting、originLabel=广播、ref/action 原样）；mark-read 经 owner-scoped UPDATE 生效，unread→0
- [x] 6.4 默认 `wake:none` 未触发任何 agent 回合（本次广播 `wake=none`，无回合记录新增）
- [x] 6.5（追加）P4 邮箱通道用**部署环境里的真实 SMTP 配置**（aliyun DirectMail，wire-mail-secrets）在 pod 内实发一封到本人邮箱，`{ok:true}`

> 注：P3 的 `notify_inbox_act` 端到端未在真机跑「带 action 的通知执行」——目前没有生产方产出带 action 的广播（广播的 action 字段留待 P5+ 的任务/事件类通知）。动作闸的权限语义已由 8 条单测钉住（未注册按名字拒绝、write 级不会 execute）。

## 7. 真机 e2e（2026-11-24，真身份 + 真环境）抓出并修复的三个缺陷

用 ego-browser 以 `aloadtree@gmail.com` 登录 `platform.finddatatech.cloud` 走完「发出广播 → 收件 box 页 → 标为已读」，抓到三个只有真用起来才暴露的问题（均已修 + 回归测试）：

- [x] 7.1 **seq 会从 1 重来 ⇒ 新广播永久漏投**。`nextSeq` 取 `MAX(seq)+1`，清空账本后编号回到 1，而各 cell 游标已停在 1 —— 下一条广播对所有已消费过 seq=1 的 cell 永不出现，且没有任何报错。改为独立单调计数器表 `broadcast_seq`（只增不减），首次从现有 `MAX(seq)` 播种。3 条回归测试：清空后继续递增 / 重启后继续递增 / 老账本接管高水位
- [x] 7.2 **通知在「待办」排到第 35 位（共 37 条）**。舰队拍板 lane 一次返回 522 条，API 正常返回通知但页面翻不到。`packages/core`（web/小程序/原生三端共用）给 `notification` lane 置顶，其余保持服务端顺序 —— 不隐藏任何东西
- [x] 7.3 **「标为已读」不减少待办**。lane 读 `state <> 'acted'`，已读的信息类通知永远留着，违反 spec「查看即已读」。改为「未读」或「已读但带 action」才是待办；读过且无事可做的不再占位，读过但还有 action 的转为 `context` 桶仍可见

> **浏览器复验（新镜像 sha-d244a53）**：通知排在第 0 位（修复前第 35 位）；点「标为已读」后 API 与 DOM 同时移除（修复前留在待办）；pod 内 `scripts/e2e-broadcast-inbox.mjs` 7/7 通过（seq 跨清空继续递增、通知是已声明 lane、已读信息类通知离开待办、已读带 action 的留下）。账本清空后计数器仍停在 2 —— 不回退。
>
> 7.1 是分布式游标的经典破口：**「当前最大序号」不等于「已发出的最大序号」**。任何按「表里现有行」推导游标的实现，只要行可以被删就会漏投。

## Workflow follow-up

- 退订/静默：客户量到三位数时再立 change（现在两位数内部客户，不做）
- 小程序端无需额外工作：`pages/inbox/index.tsx` 已在读 `/api/inbox`，通知 lane 并入即生效
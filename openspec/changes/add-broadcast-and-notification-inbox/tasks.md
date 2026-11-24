# Tasks

## 1. 数据模型与受众解析（P1）

- [x] 1.1 DB 迁移：`broadcasts`（id, actor, audience_json, hit_count, ok_count, fail_count, seq, created_at）与 `notifications`（id, broadcast_id?, recipient_kind, recipient_id, source, ref_json, action_json, title, body, state, created_at, acted_at, acted_by）；`(broadcast_id, recipient_id)` 唯一约束防重复投递
- [x] 1.2 `lib/broadcast-audience.js`：`resolveAudience(selector, identitySource)` 纯函数，支持 `org` / `role` / `userIds` / `all`；`identitySource` 为注入接口，便于单测
- [x] 1.3 单测：四种选择器各自展开正确；未知 kind 结构化拒绝；零点命中如实拒绝（不产生广播记录）
- [x] 1.4 `lib/broadcast-store.js`：广播记录 + 逐人投递分两阶段；部分失败不回滚已成功项；命中/成功/失败三个计数如实落库（7 条测试；测试抓到一个真 bug：`String(null)` 会被当成字面收件人写进库）
- [ ] 1.5 `POST /api/broadcast`（admin-gated）：受众 → 投递 → 返回广播 id 与三个计数；非管理员 403 且无任何写入
- [x] 1.6 Logto 身份源（真机验证：lex-customers=3 人、wire-customers=2 人）；**四个实测坑见记忆 `logto-management-api-four-traps`**：M2M 必须授权 `Logto Management API access` 角色、secret 必须带 `#internal:` 前缀、Management API 返回**裸数组**而非 `{users:[]}`、org 用 id 寻址（`lex-customers` 的 id 是 `hnrbfpgq2717`）
- [x] 1.7 业务角色受众：`role-system` 的角色存在 cell 的 `deployment_config["roles.assignments"]`（`{email: {primary}}`），**不在 Logto**——加 `emailsWithPrimaryRole()` 反查 + `userIdsForEmails()` 桥接；真机验证 `role:legal → 1 人`

## 2. 跨节点分发（P2）

- [ ] 2.1 网关新增 `GET /api/broadcast/pending?since=<seq>`，返回该游标之后的广播（不含正文以外的凭据）
- [ ] 2.2 cell 侧拉取任务：定时从网关拉取，展开成本节点 `notifications`，游标与通知在同一事务内写入
- [ ] 2.3 拉取任务复用既有的 cron/心跳机制，不新起一套调度
- [ ] 2.4 测试：游标推进单调；节点重启后从中断处继续（不漏不重）；慢节点不影响快节点；网关不可达时保留旧游标并重试，不丢广播
- [ ] 2.5 `server/owner-inbox.js` 追加 `notification` lane（`LANE_IDS` 第 8 项）：只读本 cell `notifications` 表，输出与既有 lane 同形；`/api/inbox` 仍是只读聚合
- [ ] 2.6 三端可见性验收：web InboxPage、小程序 `pages/inbox`、原生客户端均能在现有待办列表里看到通知，**不新增页面、不新增请求**

## 3. agent 消费面（P3）

- [ ] 3.1 `server/notify-mcp.js`：stdio + loopback 桥，与 `input-request-mcp.js` 同形；身份由 profile 注入的 env 决定
- [ ] 3.2 工具 `notify_inbox_list`：列出未处理通知（可按 source 筛选），返回 ref / action / source
- [ ] 3.3 工具 `notify_inbox_act`：执行某条通知的 action，**走工具原有的权限校验**，成功后把通知置为 `acted`
- [ ] 3.4 单测：列表只返回自己的通知；他人通知不出现也不影响计数；无 action 的通知仍可读；执行被原有权限拒绝时结果与直接调用一致
- [ ] 3.5 在 `platform.bundle.json` 注册该 MCP server；未挂载它的 agent 行为与引入前一致

## 4. 外部通道（P4，依赖 SMTP/IM 配置）

- [ ] 4.1 邮箱通道：接真实 SMTP。**前置事实（已核实）**：paas 侧 `SMTPServer=localhost:10025` 是空壳；**Logto 实例没有任何 SMTP 配置**（`logto_configs` 无 smtp 键、容器 env 命中 0）。因此需要新的发信凭据，且按 design D8 **配在 paas 的 env**，不动 Logto
- [ ] 4.1b 发信凭据到位前，邮箱通道保持「未配置」状态并向调用方如实返回，不假装已发送
- [ ] 4.2 IM 通道：复用 `sendThrough({bindingId, chatKey, text})`，按收件人绑定的通道发送
- [ ] 4.3 未绑定任何外部通道的收件人：只落收件箱，不报错（降级是正常状态）
- [ ] 4.4 复用 `bot-relay` 的限速/长度/失败隔离规则，不另写一套

## 5. 唤醒策略（P5）

- [ ] 5.1 `wake` 参数：`none`（默认）/ `batch` / `immediate`；广播记录里记下唤醒次数
- [ ] 5.2 `batch`：把同一节点的多条新通知合并成一次「你有 N 条新通知」回合，避免 N 次唤醒
- [ ] 5.3 唤醒复用 `source=event` 的回合入口，不造新触发路径
- [ ] 5.4 测试：默认不唤醒时 0 次回合；`immediate` 时唤醒次数等于 agent 收件人数

## 6. 真机验收

- [ ] 6.1 按 org 广播一条，验证命中人数与 Logto 该 org 成员数一致
- [ ] 6.2 验证通知在不同 cell 的 owner 各自收到，且各有独立游标
- [ ] 6.3 agent 从通知执行 action，验证权限与直接调用一致、状态回写
- [ ] 6.4 验证默认 `none` 时无 agent 回合被触发（查回合记录为空）

## Workflow follow-up

- 退订/静默：客户量到三位数时再立 change（现在两位数内部客户，不做）
- 小程序端无需额外工作：`pages/inbox/index.tsx` 已在读 `/api/inbox`，通知 lane 并入即生效
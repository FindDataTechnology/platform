# Tasks

## 1. 缺陷修复：归属判据（独立于身份统一，先上）

- [x] 1.1 删除 `server/routes/bot-events.js` 中 `conversationStatus === "pending"` 的静音判据，保留 `assignee.type === "User"` 判据，并把注释改为说明「pending 在 bot 收件箱里表示 AI 接待中」
- [x] 1.2 补一条回归测试：`pending` + 无指派 → 运行回合；`pending` + `assignee_type=AgentBot` → 运行回合；`open` + `assignee_type=User` → 交人静音；`pending` + `assignee_id` 有值（resolved 后被重开）→ 交人静音
- [x] 1.3 用 fd-bot 真实 `parseCallback` 重放 Chatwoot 首条消息 payload，断言解析出的 `assignee`/`conversationStatus` 与上述四种情形一致（防 payload 形状漂移）

## 2. 缺陷修复：交人动作

- [x] 2.1 `lib/escalate.js` 把交人从 `toggle_status {status:"pending"}` 改为 `POST /conversations/:cid/assignments` 指派真人；保留四类失败分类（unauthorized / rejected / unreachable / account-mismatch）
- [x] 2.2 交人目标人的解析规则（显式传入 / 配置的默认接待人）并写进函数契约；无可用目标时返回可区分的失败而不是静默成功
- [x] 2.3 更新 `lib/escalate.test.js`：覆盖成功、四类失败、无目标、以及「chatKey 的 account 与凭据不一致」四个分支
- [x] 2.4 更新 `server/routes/bots.js` 的 `POST /api/bots/:id/escalate` 注释与语义说明（不再是置状态）

## 3. 真机验收（第一步的出口判据）

- [x] 3.1 在 Chatwoot 建一条 agent bot，`outgoing_url` 指向 fd-bot 回调面；建一条 chatwoot binding 并启用
- [x] 3.2 从 Chatwoot 挂件真发一条消息，确认 AI 生成应答（这是 `pending` 判据删除前会静音的路径）
- [x] 3.3 在 Chatwoot 里把会话指派给自己，再发一条消息，确认 AI 静音
- [x] 3.4 触发一次交人，确认会话出现在人工队列且指派对象是人

## 4. AI 主动交人

- [x] 4.1 给 agent 回合挂一个交人工具，复用 `escalateToHuman`；声明三种触发情形（知识缺口 / 明确要求人 / 越权）
- [x] 4.2 触发时机放在本轮输出完成之后；补测试证明「先输出后交人」不会产生重复或断裂回复
- [x] 4.3 判断规则不得只靠模型自由裁量：至少「访客明确要求人工」由确定性规则命中（关键词 + 意图），知识缺口可由模型判断

## 5. 跨入口身份统一

> **已完成（2026-11-23 生产验证）**：铸新身份 200 / 裸 id 无 hash 403 / 正确 hash 同 id 重签 / 未知 token 404；
> Chatwoot `set_user` 接受并写入 `contacts.identifier`，二次进入命中同一 contact（未新建）。
>
> 已落：`lib/visitor-identity.js`（mint/校验/HMAC）+ `POST /api/widget/visitor-identity`
> （公开、按 website_token 路由、**只给自铸的 id 签名**）+ 官方站 Layout.astro 接线 + 15 条测试。
>
> **实现中发现的硬约束**：公开端点若接受任意 id 并签名，hash 就毫无意义（谁都能冒充任何访客）。
> 所以契约是「首次服务端铸造；复访必须回传当初拿到的 hash 才重签」，且错 hash 与不存在同形 403。
> 这条已写进路由注释与测试。剩跨入口真机验收（需官网出片后跑）。

- [x] 5.1 富交互侧铸造匿名标识（随机、无 PII、按浏览器持久化），并随会话请求提交
- [x] 5.2 Chatwoot 侧建 contact 时把该标识写入 `contacts.identifier`；已有 contact 命中同标识时复用而非新建
- [x] 5.3 标识缺失时的降级：两端各自匿名继续服务，不报错、不提示访客；运维面标注「本次未关联」
- [x] 5.4 测试：同标识二访命中同一 contact；清存储后为新访客；标识不构成读取授权（持有他人标识读不到他人会话）

## 6. 上下文携带

- [x] 6.1 交人时把富交互侧的近期对话摘要写入 `conversations.additional_attributes`，使用带前缀的命名空间键（`paas_handoff`），不写裸键
- [x] 6.2 摘要正文不得包含访客未主动提供的 PII；长度设上限
- [x] 6.3 真机验收：Copilot 里对话若干轮 → 交人 → 客服台会话里能看到摘要，且 contact 与富交互侧为同一个

## Workflow follow-up

- 上线后回填：把 Chatwoot 挂件与 Copilot 的右下角入口在视觉上收敛（两个浮标并存是现状遗留，不属于本 change 的契约）
- 若要「无客服在线时也能通知到人」，另立 change（需要 IM 或邮件通知腿）

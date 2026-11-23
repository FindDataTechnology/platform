# Design

## Context

动机见 `proposal.md` — Why。这里只记实现所需的现状与约束。

**Chatwoot 4.19.0 的真实状态机**（读源码 + 真实库行得出，2026-11-23）：

```
访客首条消息
     |
     v
+-------------------------+
| status=pending          |   conversation.rb:316
| ai_assignee=AgentBot    |   set_active_bot_conversation（源码带 TODO）
+-----------+-------------+
            |
   +--------+---------+
   |                  |
人「Assign to me」  人「Resolve」
   |                  |
   v                  v
+----------------+  +------------------+
| status=open    |  | status=resolved  |
| assignee_id=5  |  | assignee_id=5    |  ← 不清 assignee
| ai_assignee=nil|  +--------+---------+
+----------------+           |
                     访客又发消息
                             |
                   reopen_resolved_conversation (message.rb:435)
                             |
                             v
                   pending!（只改 status，保留 assignee_id=5）
```

由此，`conversation.rb:224` 的 `assignee_type` 恰好把所有「人已接手」的情形收敛成一个可判定的值：

```ruby
def assignee_type
  return ai_assignee_type if ai_assignee_type.present?   # "AgentBot"
  return 'User' if assignee_id.present?                  # 人
  nil
end
```

**字面量陷阱（已核验，不要改错）**：

| 来源 | 字段 | 值 |
|---|---|---|
| `Conversation#assignee_type` | `meta.assignee_type` | `'User'` / `'AgentBot'`（大写） |
| `User#push_event_data` | `meta.assignee.type` | `'user'`（小写） |
| `AgentBot#push_event_data` | `meta.assignee.type` | `'agent_bot'`（小写） |

`fd-bot/src/adapters/chatwoot.js` 取的是 `meta.assignee_type`，因此现有 `assignee.type === "User"` 判据**是正确的**，本次不改。

**身份字段现成可用**：`contacts.identifier` 上有 `UNIQUE (identifier, account_id)`，是 Chatwoot 专为外部系统身份定义的字段；`conversations.additional_attributes` 是 jsonb，可任意挂键。

## Goals / Non-Goals

**Goals**

- 让「AI 接待中」与「人已接手」在两端都可判定，且判定只有一个真源。
- 交人动作产生平台可发现的结果。
- 同一个访客跨入口是一段会话，转人工时上下文不丢。

**Non-Goals**

- 不追求两个入口体验相同。Copilot 的流式/图表/工具卡片在客服台侧不可得，接受这是分工。
- 不合并客服台与富交互前端。
- 不改 Chatwoot 自身代码或数据库结构。
- 不做多客服台的抽象层。当前只有 Chatwoot 一个实现面；`outward-bot-handoff` 的契约保持平台无关，但不预先建适配器框架。

## Decisions

### D1 归属判据取「指派对象」，不取状态字面量

`assignee_type === "User"` 是唯一静音条件。删除 `conversationStatus === "pending"`。

**为什么不是「pending 且无 assignee「这种折中**：`reopen_resolved_conversation` 只回退 status 而保留 assignee_id，折中写法会在「人工接手后被关闭、访客又来问」这个真实场景里把会话判成 AI 态——正是最不该让 AI 抢答的时候。`assignee_type` 已经把这个情形覆盖了。

**为什么不引入自己的状态映射表**：多一份真源就多一处漂移；Chatwoot 的 `assignee_type` 已经完备。

### D2 交人 = 指派真人，不是置状态

`POST /api/v1/accounts/:id/conversations/:cid/assignments`。备选 `toggle_status {status:"open"}` 被否：它让会话变成「无人指派的 open」，落进公共队列而不是某个人的待办，且没有触发 `bot_handoff!` 的语义。

保留 `toggle_status` 的用途是「标记已解决/重开」，与交人分开。

### D3 AI 主动交人复用同一份实现

`lib/escalate.js::escalateToHuman` 从「设定状态」改为「指派真人」，运维端点与 agent 工具都调它。备选「给 agent 单独写一个工具实现」被否：两套语义迟早分叉。

触发时机放在回合**结束后**（拿到最终文本、已发送）而非回合中，避免部分输出后断裂。

### D4 共享身份用 Chatwoot 的 `identifier`，不新建映射表

`contacts.identifier` 有唯一约束，是按账号作用域的。备选「建一张 `visitor_crosswalk` 表」被否：Chatwoot 已经提供了这个字段，再建一层等于在两份真源之间做同步。

标识铸造在**富交互侧**（第一个接触访客的通常是它），客服台侧建 contact 时带上同一个值。

### D5 转人工时上下文经 `additional_attributes` 携带

在发起交人时把 Copilot 侧的近期对话摘要写入 `conversations.additional_attributes`。备选「让客服点开一个链接去看 Copilot 的会话」被否：多一步跳转，人就不会看。

**摘要而非全文**：全文会撑大 payload 并在客服台里制造噪音；摘要 + 指向完整会话的引用是够用的。

### D6 富交互侧不存在的能力明确降级为纯文本

客服台入口只发一条文本。富交互侧的内容（图表、工具卡片）在一个文本通道里没有等价物，因此不尝试模拟。这一条写入 spec 的 Non-Goals 而非作为缺陷记录。

## Risks / Trade-offs

- **[`assignee_id` 有值但那个人早已离职/失活]** → 机器人会永久静音。Mitigation：交人失败分类里区分「指派目标不可用」；运维面提供手动解除指派。当前不做自动回收（自动解除会带来抢答风险，比静音更糟）。
- **[两个入口同时活跃，访客在两边各说一句]** → 同一会话出现交错上下文。Mitigation：以 chatKey 为序合并，时间戳排序；不做互斥锁（访客会感到被阻断）。第一版接受交错。
- **[`additional_attributes` 被其他集成同时写入]** → 键冲突。Mitigation：使用带前缀的命名空间键（如 `paas_handoff`），不写裸键。
- **[匿名标识被滥用为关联手段]** → 隐私。Mitigation：标识不含 PII，且 spec 明确它不构成读取授权；清存储即重置。
- **[`pending` 判据删除后，若某平台真的用 pending 表示「等人接」]** → 误答。Mitigation：判据按平台适配器的 `assignee` 表达，而非全局读状态字面量；没有指派信息的平台按 AI 态处理，这在 spec 里已写明。

## Migration Plan

分两次上线，因为第一步是缺陷修复，独立于身份统一：

**第一步（缺陷修复，独立可回滚）**

1. 改 `server/routes/bot-events.js`：删 `pending` 判据。
2. 改 `lib/escalate.js` + `server/routes/bots.js`：交人改正为 assignments。
3. 真机验收：建一条 chatwoot binding → Chatwoot 侧真发一条消息 → 确认 AI 应答且只在指派给人后静音。
4. 回滚：两处判断 revert 回旧实现即可，无数据迁移。

**第二步（身份统一与主动交人）**

5. agent 侧交人工具。
6. Copilot 匿名标识 + Chatwoot `identifier` 双写。
7. 交人时写 `additional_attributes` 上下文。
8. 真机验收：Copilot 里对话 → 触发作人 → 客服台看到同一 contact 且能看到上下文。

**回滚**：第二步的标识是纯增量写入（新建 contact 才带 identifier，旧 contact 不动），回滚只需停写。

## Open Questions

- 客服台的「需人工处理」视图当前是人工点 Resolve/Assign 驱动；若要在没有客服在线时也让人收到通知，需要另一条通知腿（IM 或邮件）。这不改变本 change 的任何 spec 或任务，可后续单独立项。
- 摘要由哪个模型生成、要不要落库，属于实现选择，不影响契约。

## 真机验收记录（2026-11-23）

在 www.finddatatech.cloud 的 Chatwoot 挂件上完成端到端验收（ego 真实浏览器）：

| 场景 | 结果 |
|---|---|
| 访客首条消息（`status=pending` + `assignee_type=AgentBot`）→ AI 应答 | ✅ 修复前此路径被静音 |
| 会话指派给人后，下一条消息 → AI 静音 | ✅ 60 秒内无 AI 回复 |
| `escalateToHuman` 用 agent-bot token 调 `POST .../assignments` | ✅ 200，指派给真人并清空 ai_assignee |
| 人工接管的会话在 Chatwoot 面板可见 | ✅ |

**验收中发现的两个部署事实（不是代码缺陷，但会咬人）**：

1. **`initBots()` 只在 cell 进程启动时跑。** 直接写库建 bot 后，运行中的 cell 内存里没有它，
   `/api/bots/events` 仍回 `{"ok":true}`（因为 `botForBinding` 读 DB 能找到），
   但 `handleMessage` 的 `state.bots.get()` 是空的 → 静默不跑回合。
   正规路径（`POST /api/bots` → `bots.reload()`）没有这个问题；绕过 API 直接写库才有。
   **修复方式**：重启该 cell 进程（网关按需重新 spawn，会执行 initBots）。
2. **Chatwoot 的 `conversation.id` 是 `display_id`，不是数据库主键 `id`。**
   webhook payload（`EventDataPresenter#push_data` 的 `id: display_id`）和 API 路径都用 display_id；
   SQL 直查看到的是主键。两者相差一个偏移，混用会「测试通过但改错了行」。

## D7 访客身份端点必须公开，且必须拒绝为任意 id 签名（2026-11-23 实现中修正）

初版把发放身份的端点做成 admin-gated、并接受调用方自报的 visitorId。两个都是错的，方向相反：

- **admin-gated ⇒ 没用**：访客是匿名的，浏览器拿不到登录态，端点只会回 401。
- **接受任意 id 并签名 ⇒ 比不做更糟**：hash 的全部价值是「证明这个 id 是我们的」。谁能点出任意
  id 就拿到它的合法签名，hash 就等于不存在，任何人可冒充任何访客读其历史。

落定的契约：
1. 端点公开（进 `AUTH_EXEMPT_PREFIXES`），按 **website_token** 路由到 bot——它是路由键不是凭据，
   本来就印在每页 HTML 里。
2. **id 只能服务端铸**。复访时调用方要重签，必须回传当初拿到的 `identifier_hash`；服务端用自家
   `hmac_token` 重算比对。拿不出 hash ⇒ 只有「铸一个新的」这一条路。
3. 错 hash 与「不存在」返回**同形 403**，不泄露哪些 id 存在。

安全性来自第 2 条，不是来自那个端点无害。这条不写清，下一个人很容易为了「支持传入 id」把它改回去。

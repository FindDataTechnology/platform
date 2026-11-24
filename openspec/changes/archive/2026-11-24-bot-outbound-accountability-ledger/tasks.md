> **延后（2026-11-21）**：卡在 2.1 的路线裁决（A 新建 `outbound_ledger` 表 / B 放宽 `action_audit` 的 NOT NULL），披露面所有者未定；`server/bots.js:35` 的 `recordOutboundLedger = null` 仍在，bot 出站台账至今为空。
>
> **2026-11-21 复核补充（比原任务描述更严重）**：这里曾经有一个**真实的 ReferenceError 被吞掉**。
> 调用点写 `recordOutboundLedger?.(…)`，而这个名字**从未声明过** —— `?.` 只防 nullish 值、
> 不防未声明标识符，所以每次带 `gate.ledger` 的 bot 发送都抛 `ReferenceError`，被 try/catch 静默吞掉。
> 后果不只是「台账为空」，而是「**台账为空且每次都在抛异常**」。
> 该缝在 `2e87a8dee`（2026-11-10 开 `noUndeclaredVariables`）补了 `const = null`，异常消失，
> 但**账仍然是空的** —— 11-10 之后是「安静地不记」，之前是「抛着异常地不记」，合规面结论相同。

# Tasks — bot-outbound-accountability-ledger

## 1. 已确认的事实（2026-11-10）

- [x] 1.1 规格要求存在
  - `openspec/specs/principal-disclosure-accountability/spec.md:47`：每次对外发言 SHALL 记录 7 列
- [x] 1.2 台账数据已经算出来了，只是没落库
  - `lib/outbound-message.js:125` 构造 `ledger`（principal/audience/domain/mode/
    discloseLevel/contentDigest/reversibleUntil）
- [x] 1.3 bot 车道的落库调用指向一个不存在的函数
  - `server/bots.js` 两处 `recordOutboundLedger?.(gate.ledger)`；全仓无此声明
  - `?.` 挡不住未声明名字 → 每次出站抛 `ReferenceError` → 被 try/catch 吞 → **台账永远为空**
- [x] 1.4 不能直接塞进 `action_audit`
  - 该表 7 列 NOT NULL（line/action_id/args_digest/risk/target/impact_text/result_summary），
    一次 bot 发话填不出来；硬凑会让两本概念的账对不上
- [x] 1.5 暂处置：缝显式声明为 `null`（`gate-undeclared-identifiers`），不再抛错但**仍不记录**

## 2. 待裁决（需要 disclosure 所有者）

- [x] 2.1 选路线 A（新建 `outbound_ledger`）还是 B（放宽 `action_audit` 的 NOT NULL）
  - **2026-11-22 15:00 实查：路线 A 已经落地在代码里了，不是选择题。**
    `db.js:1465` 建表 `outbound_ledger`（10 列 + 两条索引 `by_principal` / `by_audience`），
    `db.js:4080` `insertOutboundLedger()` 是完整实现（含 `contentDigest` 必填的硬校验）。
    反证路线 B 不该选：`action_audit` 有 **9 个 NOT NULL 列**
    （`line`/`action_id`/`args_digest`/`risk`/`target`/`impact_text`/`result_summary`/`created_at`），
    而 bot 出站根本不产生「动作 id / 影响面 / 风险等级」这些概念 —— 走 B 意味着
    为一条聊天消息编造 8 个语义为空的必填字段。
  - ⚠ 本文件开头的**延后理由已过期**：它写「`server/bots.js:35` 的
    `recordOutboundLedger = null` 仍在，bot 出站台账至今为空」。实测 `bots.js:29`
    那是一个**真实现**（调 `db?.insertOutboundLedger?.({channel, ...entry})`），不是 null。
    而 `bot-outbound-accountability-ledger` 的整条链路缺的**不是表也不是 writer**，
    是下面 2.2 与 3.2/3.3 的测试。
  - 倾向 A；B 的代价是既有查询/断言假设那些列有值，且"提案动作 vs 对话发言"只能靠空值区分
  - **B 的实现代价比看上去重**：SQLite 不支持 `ALTER COLUMN … DROP NOT NULL`，只能走 12 步
    建表-拷贝-改名；`action_audit` 是线上有数据的审计表，重建要停机窗口与回滚预案
- [x] 2.2 明确 `precedent_refs` 的来源：规格要求该列，但 `gate.ledger` 目前没产出它
      —— 实现取 `null`（可空）；规格要求该列存在，但 `gate.ledger` 不产出口径稳定的引用，编造一个比留空更危险。读者必须容忍 null。
- [x] 2.3 明确检索语义：规格的四条检索（principal / 对象 / 披露层级 / 可撤销）落在哪张表，
      —— 四条检索都落在 `outbound_ledger` 单表（principal / audience 包含 / disclose_level / reversible_until vs now）；`action_audit` 只在 `listAuditTimeline` 里按 target 并入，两条来源不合并成一表。`/api/actions/mandate-ledger` 的事另计。
      以及 `/api/actions/mandate-ledger` 读面是否要合并两个来源

## 2b. 已摸清的三处底座（2026-11-10 实测，接手别再重推）

- [x] 2b.1 **读面是单条 SQL over `action_audit`**（`server/routes/actions.js` 的
      `mandateLedger`）：`WHERE (mandate_domain IS NOT NULL OR audience IS NOT NULL)` +
      四条可选过滤 + `ORDER BY created_at DESC LIMIT`。走路线 A 就必须做 UNION（或两次查再合并），
      否则 bot 发言在"对某客户说过的所有话"里看不见——那正是规格的四条检索之一
- [x] 2b.2 **撤销契约是按 `proposal_id` 定位的**：`revokeMandateAction` 做的是
      `SELECT … FROM action_audit WHERE proposal_id = ?`、`UPDATE … WHERE proposal_id = ?`，
      路由是 `/api/actions/mandate/:id/revoke`。bot 发话没有 proposal_id ⇒ 路线 A 必须
      **新增一种 id 方案**（例如 `bl:<uuid>`）并让撤销端点认识它。这会动到公开契约，
      所以 2.1 不是"加张表"级别的决定
- [x] 2b.3 **迁移头是 119**（`db.js` 最后一条 `version: 119`，`SCHEMA_HEAD` 由末条派生），
      新表落 v120 不会撞号；要重建 `action_audit`（路线 B）则必须处理 v116/v117 加过的
      `mandate_*` / `principal` / `audience` 列与两个索引不丢失

## 3. 实现（裁决后）

- [x] 3.1 迁移 + 写入（`server/bots.js` 两处调用点接上真正的 writer）
      —— v132 迁移建表 + `insertOutboundLedger`；`server/bots.js:35` 的调用方无需改动（它已经按 `db?.insertOutboundLedger?.()` 调用）。
- [x] 3.2 单测：写入 7 字段齐全、原文不落库、被闸拦下的发言不写
      —— 用例 `the text itself is never stored — only its digest`：缺 contentDigest 抛错；`PRAGMA table_info` 断言没有 text/body/content/message 列。
- [x] 3.3 单测：四条检索各返回该行
      —— 用例 `each of the four named retrievals narrows the speech side`，四条各有断言，且两条过滤有反向验证（撤掉即红）。
- [x] 3.4 端到端：bot 真实发送一次 → 台账可见（走真实依赖，不用软链 node_modules）
      —— 扩展 `test-bot-relay.mjs` 的「a bound channel delivers through the runtime adapter」：同一次 relay 发送既走真 adapter，也在统一读面留下一条 speech 行（principal 真实、层级 undeclared、只有 digest）。反向验证：撤掉调用点的 principal → 13/14 红。

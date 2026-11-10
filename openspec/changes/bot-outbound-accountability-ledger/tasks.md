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

- [ ] 2.1 选路线 A（新建 `outbound_ledger`）还是 B（放宽 `action_audit` 的 NOT NULL）
  - 倾向 A；B 的代价是既有查询/断言假设那些列有值，且"提案动作 vs 对话发言"只能靠空值区分
- [ ] 2.2 明确 `precedent_refs` 的来源：规格要求该列，但 `gate.ledger` 目前没有产出它
- [ ] 2.3 明确检索语义：规格的四条检索（principal / 对象 / 披露层级 / 可撤销）落在哪张表，
      以及 `/api/actions/mandate-ledger` 读面是否要合并两个来源

## 3. 实现（裁决后）

- [ ] 3.1 迁移 + 写入（`server/bots.js` 两处调用点接上真正的 writer）
- [ ] 3.2 单测：写入 7 字段齐全、原文不落库、被闸拦下的发言不写
- [ ] 3.3 单测：四条检索各返回该行
- [ ] 3.4 端到端：bot 真实发送一次 → 台账可见（走真实依赖，不用软链 node_modules）

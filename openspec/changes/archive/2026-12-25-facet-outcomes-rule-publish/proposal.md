---
stories:
  - us-outcomes-rule-publish-effective
lane: deep
---

# Proposal: facet-outcomes-rule-publish — 规则确认后的发布/生效/撤销链与 RBAC 指令落库

## Stories

- `us-outcomes-rule-publish-effective`

## Why（2026-12-25 收尾未做项）

前四轮把规则产出做到「人工确认（待发布，未生效）」和审阅记录导出，但确认之后没有可执行的发布链：
规则文件虽然已经在工作区磁盘上，却没有任何机制保证发布的是人工确认过的精确内容、发布后 agent 后续回合真的携带它、
规则里的权限约束真的进入 RBAC 裁决，也没有停用/撤销路径。用户明确要求把「规则确认回写规则发布/RBAC 生效链」做完。

## What Changes

1. **规则发布模块 `lib/rule-publications.js`**（纯函数）：
   - `parseRbacDirectives(markdown)`：解析规则正文里的 ` ```json facet-rbac ` 代码块（单个对象或数组），逐条用
     `validatePolicy` 校验；非法块返回具名错误，不允许部分生效。
   - `rulePublicationKey` / `rulePublicationIdFor` / `hashRuleContent`：按 `cwd + 规则相对路径` 定位发布记录，内容 sha256 哈希。
   - `attachPublicationToOutcomes`：给 GET outcomes 的规则产出附 `publication`（status/publishedBy/publishedAt/occurrenceId/sameOccurrence/contentHash/rbacPolicies）。
   - `formatPublishedRulesPrompt(activeRules)`：生成 `【已发布规则 · 必须遵守】` 文本块（每条规则标题、路径、正文；有界截断）。
2. **后端 `facet/acp-chat.js`**：
   - 发布台账 `<dataRoot>/acp-chat/rule-publications.json`，记录 active/revoked 发布与历史。
   - `POST /api/acp-chat/outcomes/rule-publish`：仅允许已确认、最新 occurrence、diff 完整且磁盘文件内容等于确认的 `newText` 的规则发布；
     解析 RBAC 指令并 upsert 为 `rbac_policies`（id 绑定 `rulepub:<pubId>:<directiveId>`，默认 `mode=enforce`），再写 active 发布记录；
     任一 RBAC upsert 失败则回滚本次已 upsert 的策略并返回具名错误。
   - `POST /api/acp-chat/outcomes/rule-revoke`：停用 active 发布并撤销对应 RBAC 策略。
   - `GET /api/acp-chat/rules?cwd=`：列出当前工作目录已发布（生效中）规则摘要。
   - ACP 回合：`runTurn` 读取当前 cwd 的 active 规则并前置注入 `session/prompt` 文本块（原 userText 不变，@ 提及与标题仍基于用户原文）。
   - `facet/index.js` 把 `rbacStore` 传给 `registerAcpChatRoutes`；`lib/rbac-wire.js` 把发布/撤销映射为
     `api:acp-chat/rule-publish` / `api:acp-chat/rule-revoke` 写动作，受统一 RBAC 闸保护。
3. **前端（`acp-chat-client.ts`、`WorkspacePanel.tsx`）**：
   - 类型与 API：`AcpOutcomePublication`、`publishAcpRule`、`revokeAcpRule`。
   - 规则卡与弹层：已发布（生效中）徽标与发布信息（发布人/时间/RBAC 策略数），「发布生效」「停用发布」按钮；
     已确认待发布仍显示待发布；简报与审阅记录导出单列「已发布（生效中）」并带发布信息。
4. **收口**：蓝图 v5（17 story）与 change strict；单测/biome/build；本地 3220 Playwright stage9 实测发布→生效→撤销→RBAC 裁决→ACP 注入；
   回归 stage5–8；归档全部 outcomes changes；提交推送并发布上线。

## 本轮不做

- 不做自然语言→RBAC 的隐式推断（必须显式 `facet-rbac` 指令块）
- 不做全局审批流，不把确认自动等同于发布
- 不自动回退/改写工作区规则文件（发布前校验文件与审阅内容一致，不一致拒绝）
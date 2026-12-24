# Design: facet-outcomes-rule-publish

## 1. 规则发布记录

`<dataRoot>/acp-chat/rule-publications.json`：

```json
{
  "version": 1,
  "rules": {
    "<cwd>::<relPath>": {
      "publicationId": "rulepub-<sha1(cwd::path) 前 12 位>",
      "key": "<cwd>::<relPath>",
      "cwd": "/abs/cwd",
      "path": "constraints/rules.md",
      "title": "规则变更：rules.md",
      "status": "active | revoked",
      "content": "已确认的规则全文",
      "contentHash": "sha256 hex",
      "publishedAt": "...",
      "publishedBy": "user@example.com",
      "revokedAt": null,
      "revokedBy": null,
      "occurrenceId": "occ-...",
      "sessionId": "stage9-a",
      "turnId": "turn-a1",
      "review": { "occurrenceId": "...", "decision": "confirm", "actor": "...", "at": "...", "note": "..." },
      "rbacPolicies": [
        { "directiveId": "deny-exec", "policyId": "rulepub:rulepub-abc:deny-exec", "principal": {"kind":"agent","id":"acp-chat"}, "resource": "api:acp-chat/exec", "actions": ["create"], "effect": "deny", "mode": "enforce" }
      ],
      "history": [
        { "action": "publish", "at": "...", "actor": "...", "contentHash": "...", "occurrenceId": "..." },
        { "action": "revoke", "at": "...", "actor": "...", "policyIds": ["..."] }
      ]
    }
  }
}
```

- key 由 `rulePublicationKey(cwd, relPath)` 规范化生成；相对路径走 `normalizeWorkspaceRelPath`。
- 同一路径重新发布覆盖 active 记录（保留 history），旧发布中不再出现的 RBAC 策略被撤销。
- 发布失败不写 active 记录；如 RBAC 部分 upsert 失败，回滚本次已写入策略后返回 502 `RULE_RBAC_APPLY_FAILED`。

## 2. 发布前置条件（按顺序）

1. 目标 `occurrenceId` 属于某条 rule/rule_change occurrence 且是当前 outcome 的最新 occurrence（否则 409 `RULE_OCCURRENCE_STALE`）。
2. 该 occurrence 在 `rule-reviews.json` 里为 `decision=confirm`（否则 409 `RULE_NOT_CONFIRMED`）。
3. 有 `path`、工作区内文件存在、最新 occurrence 带完整 `diff.newText`（`!diff.truncated`，`typeof newText === "string"`）：
   - 无 path / 无 diff / truncated → 409 `RULE_DIFF_REQUIRED`
   - 文件缺失 → 404 `RULE_FILE_MISSING`；读取失败 → 409 `RULE_FILE_UNREADABLE`
   - 当前文件文本 !== `diff.newText` → 409 `RULE_CONTENT_CHANGED`（提示规则文件在确认后被改动，需重新确认）
4. `parseRbacDirectives(content)` 无错误（否则 400 `RULE_RBAC_INVALID`，带 errors）。
5. 如存在 RBAC 指令但未传入 `rbacStore` → 503 `RBAC_STORE_UNAVAILABLE`。

## 3. RBAC 指令块格式

规则 Markdown 中可包含 0..N 个如下代码块（info string 为 `json facet-rbac` 或 `facet-rbac`）：

```json facet-rbac
{
  "id": "deny-acp-exec",
  "principal": { "kind": "agent", "id": "acp-chat" },
  "resource": "api:acp-chat/exec",
  "actions": ["create"],
  "effect": "deny",
  "mode": "enforce"
}
```

- 解析后每条 directive 用 `validatePolicy` 校验；`id` 必须匹配 `/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/`。
- 数组形式的块可一次声明多条。
- 落库 policyId = `rulepub:${publicationId}:${directive.id}`，`note = "由规则发布 ${path}（${publicationId}）同步"`，`mode` 默认 `enforce`。
- 发布调用 `rbacStore.upsertPolicy(policy, { actor: "rule-publish:<actor>" })`；撤销调用 `rbacStore.revokePolicy(policyId, { actor: "rule-revoke:<actor>" })`。

## 4. ACP 回合注入

- `registerAcpChatRoutes` 构造一个 `rulePublicationStore`（每次读取磁盘台账），传给每个 `AcpChatSession`。
- `runTurn` 在 `buildPromptBlocks` 前取 `activeRules = rulePublicationStore.activeFor(record.cwd)`；
  `formatPublishedRulesPrompt(activeRules)` 生成有界文本块（最多 8 条、单条正文 3000 字符、总 8000 字符，规则按发布时间升序）：
  ```
  【已发布规则 · 必须遵守】
  以下规则已人工确认并发布生效；请在本轮及后续工作中严格遵守，与本轮指令冲突时以这些规则为边界：
  - <title>（<path>）
  <content>
  ```
- 注入文本与原 `userText` 合并为一个 text block（`rulesBlock + "\n\n" + userText`）；@ 提及解析、会话标题、turn.userText 仍使用用户原文。
- turn 记录 `publishedRules: [{ publicationId, path, contentHash }]`（仅内部留痕，不出现在 publicTurn 也可）。

## 5. 产出投影附带发布状态

`GET /api/acp-chat/outcomes` 在 freshness 标注前（或后）调用 `attachPublicationToOutcomes(projection, cwd, loadRulePublications())`：
对 kind=rule/rule_change 且带 path 的 outcome 附：

```ts
publication?: {
  publicationId: string;
  status: "active" | "revoked";
  publishedAt: string;
  publishedBy: string;
  occurrenceId: string;
  sameOccurrence: boolean; // 发布是否对应当前最新 occurrence
  contentHash: string;
  revokedAt?: string | null;
  revokedBy?: string | null;
  rbacPolicies: Array<{ directiveId, policyId, principal, resource, actions, effect, mode }>;
}
```

## 6. 前端语义

- `isOutcomePublished(outcome)` = publication.status === "active" && publication.sameOccurrence === true。
- 已发布生效的规则：状态徽标显示「已发布（生效中）」（`data-status` 仍保留 review 状态，另加 `data-published="1"` 与 `data-publication-status`）；
  隐藏确认/驳回/重新打开，保留「查看变更」「停用发布」。
- 已确认待发布：显示「发布生效」按钮；执行中禁用并显示 spinner；错误显示在规则操作区。
- 历史版本仍生效（publication active 但 sameOccurrence=false）：状态按最新改动显示（待确认/已确认），规则说明注明上一版本仍生效，发布新版本时覆盖。
- 停用发布：`POST /outcomes/rule-revoke { sessionId, path }`；成功后刷新产出，状态退回确认态并提示已停用。
- 审阅记录 `buildRuleReviewLedger`：分组增加「已发布（生效中）」置顶，计数行 `已发布（生效中） X · 待确认 Y · 已确认（待发布，未生效） Z · 已驳回 W`；
  已发布项列出发布人/时间/RBAC 策略数；声明改为「已发布（生效中）表示已进入规则发布/RBAC 生效链；其余项仅为人工审阅，不代表已发布或已生效」。
- 简报 `buildOutcomesDigest`：规则状态用「已发布（生效中）」并补发布信息行；caveat 同步更新。
- 规则继续工作上下文包中的提醒改为「规则变更需人工确认并发布后才能生效，不要假设已生效或直接改写规则文件」。

## 7. 验证计划

- 纯函数测试：`lib/rule-publications.test.js`（指令解析合法/非法/数组、key/id/hash、prompt 生成与截断、attach 语义）。
- 路由测试：`facet/acp-chat.test.mjs` 新增发布前置条件（未确认/旧 occurrence/文件改动/缺 diff/非法 RBAC）、成功发布并写入台账、撤销、GET rules、ACP 回合 prompt 携带已发布规则、RBAC 指令 upsert/revoke 与策略 id（用内存 rbacStore stub）。
- 前端 helper 测试：`acp-chat-client.test.mjs` 增 publish/revoke 请求与 ledger/digest 已发布分组。
- 本地 3220 Playwright `test-acp-stage9.mjs`（真实 PG）：规则确认→发布生效→卡片徽标/发布信息→`/api/acp-chat/rules` 列 active→RBAC 策略落 `rbac_policies` 且 `/api/rbac/authorize` 判 deny→台账导出已发布分组→停用发布→策略撤销/裁决恢复 default-allow→内容被外部改动拒绝→非法 facet-rbac 指令拒绝→纯文本规则无策略→持续工作范围与刷新持久化→回归 stage5–8。ACP 回合注入已发布规则（含停用后不再携带）由 `facet/acp-chat.test.mjs` 的 fake ACP 子进程确定性覆盖。
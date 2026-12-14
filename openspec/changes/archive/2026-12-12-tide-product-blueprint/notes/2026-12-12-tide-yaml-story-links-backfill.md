# tide.yaml 八条故事 links 回填（协调岗事实输入，12-12）

## 事实

`product-blueprints/tide.yaml`（version 2）的 8 条故事全部无 `links.changes`：

| 故事 | 已存在的对应 change（实查） |
|---|---|
| us-tide-dispatch-opens-wave | tide-run-backlog 本身（F30/F31 per-run parentId）+ 待立 dispatcher 岗 |
| us-tide-implement-gate-not-ticks | electrify-tide-gate（4.1/4.2 已验）、tide-task-plan-and-role-stages（已归档） |
| us-tide-verify-evidence-not-verdict | tide-role-verdict-filing（F21/F29）、tide-browser-evidence-live（12-12 全链） |
| us-tide-steward-three-rows | merge-steward-lane（1.1/1.2）、tide-steward-merge-card、tide-admit-review-cross-wave |
| us-tide-ledger-answers-anytime | tide watch（tide-watch-notify）、tide-dashboard 本地优先链 |
| us-tide-evidence-per-change | story-evidence-binding（F27/F28 已修）、acceptance.yaml 系列 |
| us-tide-budget-and-whitelist | tide-budget-enforcement（3.1）、F30 per-run parentId、F36 环境重试 |
| us-tide-blueprint-drives-itself | tide-product-blueprint（已归档）、本回填卡 + dispatcher 岗 |

## 要求（回填纪律）

1. **只填真实链路**：每条 link 必须指向一个真实存在（active 或 archive）的 change，
   且该 change 的 proposal 需注册 `stories:` 声明（双侧登记，lib/blueprint-rules.js
   crossCheckRelations）；单侧挂链接会被 `check-product-blueprint changes --strict` 判红。
2. **补 acceptance.yaml 场景声明**：故事判 verified 需要 gate 证据（F27/F28 已修好
   读取链），当前 8 条 0 verified 的主因就是声明缺失。
3. 预计效果：tide 域从 0/8 起步动账；us-tide-blueprint-drives-itself 的 A1/A2
   （双 strict 机检）会有真实链路可证。
4. 判据：`node scripts/check-product-blueprint.mjs changes --strict` 绿 +
   `tide blueprint board` 中 tide 域出现非 ready 状态的故事。

## Why

系统里有四套自迭代通道（技能、人格、配置、承载），每一条都被同一个前提卡住：**只有人能签字**。
这个前提不是设计野心，是三条硬编码——`classifyProvenance` 见到 `resolvedBy !== "owner"` 一律判
`deputy-ruled`（`lib/precedent-grade.js:54-55`）、`listCitablePrecedents` 的 where 子句写死
`resolved_by = 'owner'`（`server/routes/fleets-db.js:1007`）、两处晋升端点用 `requireUser` 挡在前面
（`server/skill-evolution-routes.js:127`、`persona-evolution-routes.js`）。于是「越用越好用」这件事
在实现上等于「越用越多人签字」。

本变更把签字权从**身份**换成**结构独立性**：谁提的不许自己判、判的不许自己验、验的模型不许是判的
模型、输入必须盲。人退到审计位（可读、可停、可撤），不再是任何一步的必经。同时修一条断链——
晋升写进 `custom_skills` 后没有任何服务端消费者把技能落到磁盘，实际生效要等下一次重启
（`skill-evolution.js:116` 的注释说的「materializer mirrors on the next CRUD broadcast」并不成立：
`skills_changed` 全仓零服务端消费者，且 `symlinkSync` 允许悬空链，症状是全绿）。

## What Changes

- **修晋升断链（前置）**：`custom_skills` 的写入必须同刻物化落盘，不等重启；`skills_changed` 广播
  要么接上服务端消费者，要么由写入方直接物化。人格晋升按同一口径处理。
- **等级从身份改为独立性**：新增两个等级
  `agent-independent`（独立性图成立，有第三方验证）与 `agent-independent-unverified`
  （图成立但无第三方验证，可引用且标注未验证）；`agent-self`（图上有环或自己判自己）保持不可引用。
  三级扩为五级，仅前两级与两个 agent 独立级可作判例。
- **判例引用闸去掉身份硬编码**：`resolved_by = 'owner'` 改为按等级判定。
- **判定记整条链**：`detail` 落 `{proposer, decider, grader, independence, counterfactual?}`；
  反事实仅对 `NON_DOWNGRADABLE`（`destructive`/`publish`）生成。
- **人的位置改为可介入**：晋升/裁决端点接受独立判定作为授权依据；人保留读、停、撤。
- **高影响类别的委托边界交给使用者（5.4，2026-11-21 加）**：`config-change`/`hr`/`spend`
  从「硬编码永不可委托」改为「默认锁死、使用者可显式解锁」。解锁需同时声明路由与解锁集合
  两个独立事实，并必须带撤销窗；写入口只认真人，代理不得修改自己的授权边界。

## Capabilities

### New Capabilities

- `agent-decision-independence`: 一个结论能否被引用为判例，由独立性图判定（提案者≠裁决者≠验证者、
  验证模型≠裁决模型、验证输入盲、签名链无环），不再由签字人身份判定。

### Modified Capabilities

- `agent-personal-deputy`: 「判例三级分级且仅前两级可作判例」扩为五级，agent 独立裁定在图上成立时
  可入判例集；「审计官以受限工具面输出三态结论」增加验证者身份与盲输入要求。
- `skill-self-evolution`: 「人终审晋升与 lineage 留痕」改为独立判定或人任一即可晋升；新增晋升同刻
  物化的硬约束（不得等重启）。
- `agent-fleet-decision-delegate`: 常务岗裁决在独立性成立时取得判例资格，不再一律 `deputy-ruled`；
  裁决所记字段扩展为整条签名链。

## Impact

- **代码**：`lib/precedent-grade.js`（等级与图判定）、`server/routes/fleets.js`（deputy/auditor
  裁决写入、precedent 端点）、`server/routes/fleets-db.js`（判例引用查询、`detail` 投影）、
  `server/skill-evolution.js` + `server/skill-evolution-routes.js`（晋升授权与同刻物化）、
  `server/persona-evolution*.js`（同一口径）、`server/owner-inbox.js`（读链）。
- **接口**：`POST /api/skill-evolution/candidates/:id/promote` 与 deputy/persona 裁决端点接受
  非人类主体；响应增带独立性结论。加性，无删除。
- **数据**：两列新增（`decision_items.revocable_until` / `revoked_at`），只读默认 NULL，
  存量零回填。所需其余字段（`member_id`/`resolved_by`/`resolved_by_model`/`auditor_verdict`/
  `ruling_evidence`/`precedent_grade`/`detail`）全部已在表内。
- **风险**：独立性检查若只做「三个值互不相等」，同一支舰队可占满三个位置——必须做签名链环检查，
  否则等级会形式上成立、实质为空（`lib/precedent-grade.js:17-28` 记的正是这一族事故）。
  另一风险是判定成本：盲比至少两臂加一次评判，须带预算门，否则重复 `budget_exhausted` 事故。

**Non-goals**：不修 `memory.read.scope` 的消费方（与「能不能学」正交）；不把 focus overlay 变成
工具面；不打通 `delegate_task` 跨 cell；不新增判定车道。
（5.4 修订后「不动权限模型」不再是 non-goal——让使用者自己决定代理的边界，是本变更的一部分。）

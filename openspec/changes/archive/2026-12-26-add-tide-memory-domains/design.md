# Design: add-tide-memory-domains

## Context

- **声明链的根是 pack，不是 fleet 模板。** 落盘入口
  `server/pack-memory-policy-landing.js:92-101,138`：`compilePackMemoryPolicy(manifest.memory, {packId})`
  → `packMemoryRootKey(packId)` → `d-<packId>`（`lib/pack-memory-policy.js:12-16,55`）。
  调用方 `server/fleet-provisioner.js:199,330-340` 把**被安装 pack 的 manifest**
  与其 `packId` 一起传进来；成员自己的命名空间是 `d/<pack>/<agent>`
  （`lib/pack-memory-policy.js:12-16` 注释引用的 `memoryNamespaceFor`）。所以六岗记忆的
  策略根是 `tide-coding-roles` 这个 pack 的根，**roles manifest 是决定性声明源**；
  `tide-coding-fleet` 模板的 memory 块是另一个根（`d-tide-coding-fleet`），
  只能作为一致性检查，不能替代 roles。
- **当前两处都缺 schema 轴**：roles manifest 无 `memory` 块；fleet 模板的 memory
  块只有四个轴（远端 main `eb22904b`，`tide-coding-fleet/manifest.json:532-544`）。
- **平台已有全套能力**：`DOMAIN_KEY_VOCABULARY` 含 `change`
  （`lib/pack-memory.js:61-63`）、`dev` 域两键（`:78-84`）、编译进策略文档
  （`lib/pack-memory-policy.js:46,78-103`）、fd-memory 侧索引与
  `ledgerRefFor("change") → task_ledger:change=<v>`（`fd-memory@8e63da2:src/db.ts:162,231-236,624-639`）。
  未声明时 `compilePackMemoryPolicy` 返回 `empty:true`，落地器**不写**（空文档 = CLEAR），
  所以缺声明 = 策略行不存在，没有任何默认兜底（`lib/pack-memory.js:440-445` 无 schema 默认）。
- **页侧契约缺 change 键**：`openspec/specs/tide-review-role/spec.md:33` 只钉了页路径
  `tide/<wave>/review/<change>`；reviewer/combined prompt 都不要求 frontmatter 带
  `change`。fd-memory 的 dev 索引按声明的 `key_by` 读元数据键，页不带键就不进索引。
- **cross-repo pending 已有先例**：`server/tide-topology.js:64,150` 对
  `resources.cliVerbs` 的 pack 半边明确「reported as pending — never hidden, never
  counted as green」；本 change 沿用同一口径。

## Goals / Non-Goals

**Goals**

- 把 `change` 声明变成**可判红的事实**：roles pack 必须编译出
  `{key_by:"change"}`；缺声明时门红（`--strict`），report 模式只许 `pending`。
- 判词页的 change 元数据指令由**一个纯函数**生成，reviewer 卡与 combined judge 卡
  共用，杜绝两处文案漂移。
- 明确权威边界：`wave_reviews` / `task_ledger` 是权威，记忆页只是投影，不得反写。
- 在 pack 半边落地前，读面诚实显示 pending——不把「平台支持」冒充「已生效」。

**Non-Goals**

- 不改 fd-memory 的域词表/索引/召回（`dev` 两键已支持）。
- 不迁移历史页、不批量补写 `change` 元数据。
- 不做新的 UI/看板；按 change 过滤的记忆读面另立。
- 不把 `key_by` 放进平台默认（会让「声明」与「默认」不可区分）。
- 不改 `tide-guide` pack 的 `key_by: wave`（它是使用指南，不是六岗判词页）。

## Decisions

**D1：roles pack 是决定性声明源；fleet 模板只做一致性检查。**
门读两个 manifest：
- `tide-coding-roles`：必须以 `memory.schema.key_by: "change"` 通过
  `compilePackMemoryPolicy` 且 `doc.key_by === "change"`；否则 `--strict` rc=1。
- `tide-coding-fleet`：若存在 `memory.schema.key_by`，必须同为 `change`，否则
  `fleet_conflict` rc=1；不存在则报 `fleet:pending`（不单独判红——它不是成员
  记忆的根）。
理由见 Context 第一条：成员命名空间与策略根都由 roles pack 决定。

**D2：选 `change`，不选 `wave`；`key_by` 每根只有一把键。**
判词页与 findings 的主语都是 change（审核对象、归档采集对象）。波次召回仍可由
路径 `tide/<wave>/…` 与普通 `wave` 元数据承担。旧 5.11 写的 `wave` 在本 change
被取代：一个根不能同时索引两把键，选 change 才能让「按 change 看判词/召回
findings」成为一次索引查询而不是路径扫描。

**D3：门分三态，pending 不是绿。**
`scripts/check-tide-memory-domain.mjs` 输出 `{pack, declared, effective, state}`：
- `declared`：编译文档含 `key_by:"change"`；
- `pending`：manifest 可读、无 `schema.key_by`（当前真实态）；
- `invalid`：词表外键 / 域键不一致 / 编译错误（点名 `schema_key_by_invalid` 等）；
- manifest 缺失或 JSON 坏 → rc=2（工具失败，不冒充 pending）。
`--strict`：仅 `declared` rc=0；`--report`：`pending` rc=0 但输出 `state=pending`，
且**不得**输出 green/ok/pass 字样（机检用 grep 钉死）。

**D4：判词页指令单一来源，页是投影。**
`lib/tide-memory-domain.js::verdictPageMetaLine(change, wave)` 返回固定段落：
页面路径 `tide/<wave>/review/<change>`；frontmatter `change: <id>`、
`ledger_ref: task_ledger:change=<id>`、`verdict`、非空 `reasons`；并写明
`wave_reviews` 行是准入唯一权威，页不得反写台账。`reviewerPromptFor()` 与
`combinedJudgePromptOf()` 都调它，测试用「同一函数、两处调用」的结构判据 +
`combinedJudgePromptOf` 的真实输出断言。

**D5：不接现有的 `verify-tide-pack-facts.mjs`，新门是唯一判据。**
该脚本当前 rc=1，且两条红（`reviewer effective has no memory_write_page`、
`roles pack carries exactly 1 inline skill`）与本 change 无关——把它接进来会让
「本 change 红不红」取决于别人的陈旧断言，制造假红；而只 grep 它的输出又会
把它的红藏起来，制造假绿。新门 `scripts/check-tide-memory-domain.mjs` 只读
manifest 的 `memory.schema.key_by`，三态输出（declared/pending/invalid）与
既有 `tide-topology` 的 cross-repo pending 纪律一致（`server/tide-topology.js:64-67,150`），
但不复用它的失败集。

**D6：跨仓半边 env-gated，不伪造完成。**
fleet-packs 的 roles manifest 声明走工作区根 openspec 的
`tide-v2-task-lease-acp-workers` 5.11；本 change 的 4.1 卡 `cls: env-gated`，
验收是 `--strict` 转绿。它在本仓不可派发，因此不占 codeable 槽，也不把
「门存在」冒充「声明已落地」。

## Risks / Trade-offs

- **跨仓延迟**：pack 半边不在本仓，`--strict` 会长期红。这是设计意图（红门提醒），
  风险是有人把红当 flake——门输出点名 `roles` 与 `pending`，不模糊。
- **两个根**：若只在 fleet 模板声明，成员根 `d-tide-coding-roles` 仍无策略。
  门把 roles 设为决定性，fleet 仅一致性检查，避免「绿了但成员根没生效」。
- **历史页不可召回**：旧页没有 `change` 元数据，不迁移；按 change 召回只覆盖
  声明落地后新写的页。这是兼容选择，不静默重写历史数据。
- **reviewer 忘写元数据**：页质量由 persona + prompt 双保险；spec 场景把
  「缺 change 的页不计入召回」写死，读面不猜测。
- **令牌/隐私**：门只读 manifest 文本；prompt 不含 token；不改 fd-memory 写面。

## Migration

无状态迁移、无台账 schema 变更。声明落地后新页带 `change` 键；旧页保持原样；
fd-memory 无需升级。回滚 = 撤掉 roles manifest 的 `schema.key_by` 或让门回到
`--report`，平台侧代码零依赖（纯读 + 纯字符串）。

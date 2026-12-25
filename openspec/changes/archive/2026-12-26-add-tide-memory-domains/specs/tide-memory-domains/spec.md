# tide-memory-domains — spec delta (add-tide-memory-domains)

## Purpose

> 以下每条外部断言都带复跑命令与真实输出；外部仓以远端 main 为准。 **真缺口：tide 六岗的 pack 没有任何 schema.key_by 声明（双端核验，远端 main）。** fleet-packs 远端 main=eb22904bd3cccf87daf15df54c5cbc0a18cb2df1 （git ls-remote origin refs/heads/main 实读）： bash gh api repos/FindDataTechnology/fleet-packs/contents/tide/tide-coding-roles/manifest.json?ref=main \ -q .

## ADDED Requirements

### Requirement: tide 岗位包必须声明 dev 域的 change 索引键

`tide-coding-roles` pack SHALL 在其 `memory.schema.key_by` 声明 `change`；`tide-coding-fleet` 模板如携带该键 MUST 同为 `change`。声明 MUST 经 `lib/pack-memory.js` 的封闭词表校验，并由 `compilePackMemoryPolicy()` 编译成根策略文档；pack MUST NOT 新增域或键。未声明时读面 MUST 报 `state=pending`，MUST NOT 报 green。

#### Scenario: roles 声明 change 即编译进根策略文档

- **WHEN** `tide-coding-roles` 的 manifest 写 `memory.schema.key_by: "change"`，其余轴照旧
- **THEN** `compilePackMemoryPolicy(manifest.memory, {packId:"tide-coding-roles"})` 返回 `ok:true`、`doc.key_by === "change"`、`empty:false`；门 `--strict` 退出 0 且 `state=declared`

#### Scenario: 未声明时是 pending，不是绿（负向对照）

- **WHEN** 以 fleet-packs 远端 main `eb22904b` 的形态运行门：roles manifest 无 `memory` 块，fleet 模板 memory 块只有 store/read/write/process
- **THEN** `--report` 输出 `roles:pending`（rc=0），`--strict` 退出 1 并点名 `tide-coding-roles` 缺 `schema.key_by`；输出 MUST NOT 含 green/ok/pass 结论

#### Scenario: 词表外键被拒并列全量已知键

- **WHEN** roles manifest 写 `memory.schema.key_by: "sprint"`
- **THEN** 声明被拒收，错误码为 `schema_key_by_invalid`，错误文本列出当前全量已知键（含 `wave`/`change`）；门 `--strict` 退出 1

#### Scenario: roles 与 fleet 的键冲突不静默择一

- **WHEN** roles 写 `schema.key_by: "change"` 而 fleet 模板写 `schema.key_by: "wave"`
- **THEN** 门 `--strict` 退出 1 并报 `fleet_conflict`；MUST NOT 以 roles 或 fleet 任一侧静默覆盖另一侧

### Requirement: 判词页必须携带 change 键与台账引用

审核岗写 fd-memory 判词页 `tide/<wave>/review/<change>` 时，页 frontmatter MUST 携带 `change: <change>`、`ledger_ref: task_ledger:change=<change>`、`verdict` 与非空 `reasons`。reviewer 卡 prompt 与 combined judge 卡 prompt MUST 由同一纯函数 `verdictPageMetaLine()` 生成该指令，MUST NOT 各写一份文案。缺 `change` 键的页 MUST NOT 被计入按 change 的判词召回。

#### Scenario: reviewer 卡 prompt 带页面路径与 change 元数据

- **WHEN** 派发一个 change 的 reviewer 卡（`reviewerPromptFor("add-tide-memory-domains", …)`）
- **THEN** prompt 含 `tide/<wave>/review/add-tide-memory-domains` 页路径、`change: add-tide-memory-domains`、`ledger_ref: task_ledger:change=add-tide-memory-domains`；`tide review-state` 仍是 FINAL STEP 的准入唯一写入

#### Scenario: combined judge prompt 与 reviewer prompt 同源

- **WHEN** 同一 change 走 `review_verify: combined`
- **THEN** `combinedJudgePromptOf()` 输出中的判词页段落与 `verdictPageMetaLine()` 的输出逐字相同；MUST NOT 出现第二份手写文案

#### Scenario: 缺 change 键的页不算按 change 召回（负向对照）

- **WHEN** 判词页只有路径与 `verdict`/`reasons`，frontmatter 没有 `change` 键
- **THEN** fd-memory 的 dev 域按 change 召回 MUST NOT 命中该页；读面 MUST NOT 从路径文本猜出 change 键

### Requirement: 台账是判词权威，记忆页不得反写

`wave_reviews` 与 `task_ledger` SHALL 是 verdict 与 change 状态的权威；记忆页只是投影。页与台账不一致时读面 MUST 以台账为准，MUST NOT 用页内容覆盖或补写台账。页写成功而台账行缺失时，admit MUST 仍判 missing。

#### Scenario: 页与台账不一致以台账为准

- **WHEN** 一条 `change` 判词页的 verdict 与 `wave_reviews` 行不一致
- **THEN** 读面 MUST 以 `wave_reviews` 为准并把页标为过期投影，MUST NOT 用页内容覆盖或补写台账

#### Scenario: 页存在不等于判词已交卷

- **WHEN** 判词页写成功但 `tide review-state` 未落 `wave_reviews` 行
- **THEN** admit 的 `:review` 仍判 missing；MUST NOT 以页存在宣称判词已交卷

### Requirement: 读面与门必须区分 declared 与 pending，不得把未声明报成绿

`scripts/check-tide-memory-domain.mjs` SHALL 读 `FLEET_PACKS_ROOT` 下的 roles/fleet manifest 并输出 `{pack, declared, effective, state}`。`--strict` 仅对 `state=declared` 退出 0；`--report` 对 `pending` 退出 0 但输出 `state=pending`，MUST NOT 输出 green/ok/pass 结论；manifest 缺失或 JSON 解析失败 MUST 退出 2，MUST NOT 降级为 pending。

#### Scenario: 当前 packs 形态 report 为 pending

- **WHEN** `FLEET_PACKS_ROOT` 指向远端 main `eb22904b` 形态的工作树
- **THEN** `node scripts/check-tide-memory-domain.mjs --report` 退出 0 并输出 `roles:pending`；输出不含 green/ok/pass

#### Scenario: pack 半边落地后 strict 转绿

- **WHEN** roles manifest 声明 `schema.key_by: "change"`（fleet 模板无 schema 键）
- **THEN** `--strict` 退出 0 且 `state=declared`；fleet 侧单独报 `fleet:pending`，不阻塞

#### Scenario: 工具失败不冒充 pending

- **WHEN** roles manifest 不存在或 JSON 解析失败
- **THEN** 门退出 2，stderr 点名文件与解析错误；MUST NOT 报 `pending`，MUST NOT 退出 0

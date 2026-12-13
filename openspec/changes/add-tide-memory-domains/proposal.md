---
story: none
story_exempt_reason: "tide 记忆 dev 域声明与判词页按 change 索引的机制修复——平台能力已在（change 键、编译、落盘），缺的是 tide pack 的 schema.key_by=change 声明与判词页的 change 元数据；产品故事由 tide 岗位包蓝图另行承接"
---
# Proposal: add-tide-memory-domains

## Why

> 以下每条外部断言都带复跑命令与真实输出；外部仓以远端 main 为准。

- **真缺口：tide 六岗的 pack 没有任何 `schema.key_by` 声明（双端核验，远端 main）。**
  `fleet-packs` 远端 main=`eb22904bd3cccf87daf15df54c5cbc0a18cb2df1`
  （`git ls-remote origin refs/heads/main` 实读）：

  ```bash
  gh api repos/FindDataTechnology/fleet-packs/contents/tide/tide-coding-roles/manifest.json?ref=main \
    -q .content | base64 -d | grep -c '"memory"'
  gh api repos/FindDataTechnology/fleet-packs/contents/tide/tide-coding-fleet/manifest.json?ref=main \
    -q .content | base64 -d | grep -n -A12 '"memory"'
  ```

  真实输出：roles manifest（blob `c62f7feb`，92116 bytes）`grep -c '"memory"'` = `0`；
  fleet manifest 的 memory 块在远端 main 第 `532-544` 行，只有
  `store.home=member / read.scope=own+shared / write.authority=private / process.distill=on`，
  **没有 `schema`、没有 `key_by`**。现有事实脚本 `scripts/verify-tide-pack-facts.mjs`
  只断言 store/read/write 三轴与 `perRole===0`（`:173-185`），**不读 `schema.key_by`**；
  而且它当前已因两条与本 change 无关的陈旧断言 rc=1（`reviewer effective has no
  memory_write_page`、`roles pack carries exactly 1 inline skill`），所以它不能当本
  change 的门——新门必须独立，免得把别人的红/绿混进这条判据。

- **历史账：这条声明被计划过，但从未落地。**
  `openspec/changes/archive/2026-12-11-tide-v2-task-lease-acp-workers/tasks.md:97`
  写着「roles/fleet pack 声明 … `schema.key_by=wave`」，至今未勾——所以「缺 key_by」
  不是新发明的口径，是一条没做完的账（本 change 把 `wave` 改成 `change`，见 design D2）。

- **平台侧能力早已齐备（负向对照：不是「没有能力」，是「没人声明」）。**
  - `lib/pack-memory.js:61-63` `DOMAIN_KEY_VOCABULARY` 已含 `change`；`:78-84`
    `DOMAIN_KEYS_BY_DOMAIN.dev = ["wave","change"]`；`:237` 词表外的键报
    `schema_key_by_invalid` 并列全量已知键。
  - `lib/pack-memory-policy.js:46` `POLICY_KEYS` 含 `key_by`；`:78-103`
    `compilePackMemoryPolicy()` 把声明编译成根策略文档（未声明 `process`/`schema`
    时 `empty:true`）。
  - `server/pack-memory-policy-landing.js:92-101,138`：`empty` 时返回
    `pack_declares_no_process` 且**不写**——空文档在 fd-memory 里是 CLEAR，所以
    「没声明」= 策略行不存在，MUST NOT 用平台默认补一个 `key_by`。
  - `fd-memory` 本地 checkout `8e63da2bb17cb55afe29a2261a925b5879462261`
    （origin `FindDataTechnology/fd-memory`）：`src/db.ts:162`
    `DEV_DOMAIN_KEYS = ["wave","change"]`；`:231-236` `ledgerRefFor("change",v)`
    → `task_ledger:change=<v>`；`:624-639` `declaredDomainKey()` 读根的
    `key_by` 消费它；`src/test/memory-policy.test.ts:668-690` 断言 declared
    `key_by` 被接受、词表外键被点名拒收、并在 resolve 里标记 `executed`。
  - `lib/pack-memory.js:440-445` `PLATFORM_MEMORY_DEFAULTS` **没有 schema 默认**：
    所以「未声明」不会被任何默认值兜底，`key_by` 永远不生效。

- **下游契约也不要求页里带 change 键（所以即使声明了也索引不到）。**
  `openspec/specs/tide-review-role/spec.md:33` 只要求审核岗写
  `tide/<wave>/review/<change>` **页**（路径），没有要求 frontmatter 带
  `change` 键或 `ledger_ref`；`scripts/tide-run-backlog.mjs:2445-2480` 的 reviewer
  prompt 与 `server/tide-task-plan.js:126-160` 的 combined judge prompt 都没有
  「判词页写 change 元数据」这一步。页不携带该键，fd-memory 的 dev 域索引就看不见它。

- **规模（真实台账，2026-12-13 本回合复跑）：**

  ```bash
  sqlite3 ~/.facet/tide.db "SELECT COUNT(*) FROM wave_reviews; \
    SELECT COUNT(*) FROM wave_reviews WHERE reasons!='[]' AND reasons IS NOT NULL; \
    SELECT verdict,COUNT(*) FROM wave_reviews GROUP BY verdict;"
  ```

  真实输出：`588` 条审核判词、`527` 条带非空 reasons（`block=417 / pass=171`）。
  这些判词的记忆页没有 change 索引，按 change 召回/跨 change 聚合只能扫路径；
  findings 箱（`add-findings-capture-loop`）按域召回也同样缺这把键。

- **选 `change` 而不是 `wave`：** 判词页与 findings 的自然主语都是 change
  （审核对象、归档采集对象都是 change）；`key_by` 是每个 pack 根**一把**键，
  不能同时是 wave 与 change。波次召回仍可由路径 `tide/<wave>/…` 与普通
  `wave` 元数据承担，不占 `key_by`。旧 5.11 计划的 `wave` 由本 change 取代，
  理由写进 design D2。

## What Changes

1. **纯模块 `lib/tide-memory-domain.js`（新）**：只读 pack manifest 的 `memory` 块，
   复用 `lib/pack-memory.js` 的封闭词表与 `lib/pack-memory-policy.js` 的编译，
   提供：
   - `tideMemoryKeyOf(manifest)` → `{declared, path}`（`memory.schema.key_by`）；
   - `tideMemoryPolicyState({manifest, packId})` → `{ok, state:"declared"|"pending"|"invalid", keyBy, doc, errors}`；
   - `verdictPageMetaLine(change, wave)` → 判词页的固定指令行（页面路径、
     `change: <id>`、`ledger_ref: task_ledger:change=<id>`、`verdict`/`reasons`、
     「台账权威」）。零 IO，不复制词表。
2. **门 `scripts/check-tide-memory-domain.mjs`（新）**：读
   `FLEET_PACKS_ROOT`（缺省 `../fleet-packs`）的 roles/fleet manifest：
   `--strict` 只在 roles pack 编译出 `key_by:"change"` 时 rc=0，否则 rc=1 点名
   （`pending` / `schema_key_by_invalid` / `fleet_conflict`）；`--report` 对
   `pending` 退出 0 但输出 `state=pending`，**MUST NOT 输出 green**；manifest
   读不到/JSON 坏 rc=2，不冒充 pending。
3. **判词页接线（同一纯函数，两处 prompt）**：
   `scripts/tide-run-backlog.mjs` 的 `reviewerPromptFor()` 与
   `server/tide-task-plan.js` 的 `combinedJudgePromptOf()` 在 FINAL STEP 前插入
   `verdictPageMetaLine()` 的同一段文字；`tide review-state` 仍是准入唯一权威，
   记忆页只是投影。
4. **不改已陈旧的事实脚本**：`scripts/verify-tide-pack-facts.mjs` 当前 rc=1 且两条
   红与本 change 无关（见 Why 末条）；pending 由新门自己报，MUST NOT 借旧脚本的
   rc 冒充本 change 的判据。
5. **跨仓半边（fleet-packs，env-gated）**：`tide/tide-coding-roles/manifest.json`
   （单一真源 `template.json`，经 `cast_fleet_template.py` 重铸）加
   `memory.schema.key_by: "change"`；`tide-coding-fleet` 的 memory 块如保留，
   MUST 与 roles 同键，不得冲突。验收 = `node scripts/check-tide-memory-domain.mjs --strict`
   由红转绿。该半边归工作区根 openspec（`/Users/chengsishi/finddata/openspec`
   的 `tide-v2-task-lease-acp-workers` 5.11）执行；本 change 只保证门先红、后绿，
   不冒充已生效。

**Out of scope**：不改 fd-memory 服务（`dev` 域两键已支持）；不迁移/重归类历史页
（无 `change` 元数据的旧页保持原样）；不做新的记忆 UI（判词页读面走既有 memory
recall，按 change 过滤的 UI 另立）；不把 `key_by` 加进 `PLATFORM_MEMORY_DEFAULTS`
（声明必须由 pack 写，平台默认会让「已声明」不可读）；不改 `tide-guide` pack
（它已声明 `key_by: wave`，是使用指南而非六岗判词页）。

## Impact

- 代码面：`lib/tide-memory-domain.js`（新）、`scripts/check-tide-memory-domain.mjs`
  （新）、`scripts/test-tide-memory-domain.mjs`（新）、
  `scripts/test-check-tide-memory-domain.mjs`（新）、
  `scripts/test-tide-verdict-page-prompt.mjs`（新）、
  `scripts/tide-run-backlog.mjs`（reviewer prompt）、
  `server/tide-task-plan.js`（combined judge prompt）。
- 跨仓面：`fleet-packs` 的 roles manifest 一行声明（经 template 重铸）；
  门在它落地前恒红（`--strict` rc=1），`--report` 恒 pending。
- 行为面：判词页多一段固定元数据指令；未声明时行为零变化（门只报告）；
  `claude`/`doubao` 的派发路径不变。
- 安全面：只读 manifest 与纯字符串，不读令牌、不写远端；不把 memory token
  带进 prompt；记忆页不得反写台账。
- 基线：卡给定 `863c3532f5c4baea35b92bb5b30a010f984cc711`；本回合 HEAD
  `198e2fa558c740621f228327099d8f045e807d80`（`drive/optimization-c`）。

## 判据

- 本 skeleton 自身：`node scripts/check-optimization-skeletons.mjs
  add-tide-memory-domains` rc=0（四件齐 + `npx openspec validate
  add-tide-memory-domains --strict` rc=0）。
- 实施验收（后续卡）：纯模块与门测试全绿；`--report` 在**当前** fleet-packs main
  输出 `state=pending` 且 rc=0、`--strict` rc=1（负向对照：缺口真实存在）；
  pack 半边落地后 `--strict` rc=0；两处 prompt 均含同一段
  `change: <id>` + `ledger_ref: task_ledger:change=<id>` 指令。

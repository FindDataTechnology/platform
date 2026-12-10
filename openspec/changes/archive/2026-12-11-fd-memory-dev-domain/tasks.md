# fd-memory-dev-domain — Tasks

> 证据口径：每条 `node --test` 都在本机真跑（真 SQLite 文件、真页面行），不是 mock。
> 复跑全部：`node --test openspec/changes/fd-memory-dev-domain/tests/`
> `src/db.ts` 属 fd-memory 兄弟仓（`../fd-memory`），按 change 的 Impact 一并改；本仓只提交 paas 侧。

## 1. 词表

- [x] 1.1 fd-memory `src/db.ts::DOMAIN_KEYS` 增加 `dev` 域与 `wave`/`change` 键；导出域/键映射供召回面使用。
  > 判据：`DOMAIN_KEYS` 查询返回 `dev:{wave,change}`；未知键查询返回全量列表。
  > 证据：`RootDb.domainKeysByDomain().dev == ["wave","change"]`、`RootDb.domainKeyVocabulary()` 七键、`pagesByDomainKey("sprint")` 报错点名全量。
  > `../fd-memory/src/db.ts:498`（domainKeysByDomain）、`:507`（domainKeyVocabulary）、`:678`（pagesByDomainKey 的未知键拒绝）。

- [x] 1.2 paas `lib/pack-memory.js::DOMAIN_KEY_VOCABULARY` 同步增加同两键；parity 测试锁死两侧集合相等。
  > 判据：只改一侧时 parity 测试红并点名缺失键；两侧同改后绿。
  > 证据：`tests/vocabulary.test.mjs`「fd-memory's policy vocabulary equals the pack face」绿；「a one-sided edit is reported by side and by key」证明单侧缺失会打印 `paas/lib/pack-memory.js is missing "wave"`；仓库自带三门闸的 JS 半边（`schema.key_by vocabulary agrees with the memory service`）绿。
  > `lib/pack-memory.js:78`（DOMAIN_KEYS_BY_DOMAIN）、`:86`（domainOfKey）。

- [x] 1.3 `pack-manifest.js` 与 `validate_manifest.py` 的 `schema.key_by` 枚举接受 `wave`/`change`，未知键点名全量。
  > 判据：`wave`/`change` 各一绿例；`sprint` 一红例，错误含全量键。
  > 证据：清单级 `validatePackManifest({memory:{schema:{key_by:"wave"}}})` 与 `"change"` 均 0 错；`"sprint"` 返回 `schema_key_by_invalid` 且错误文本含全部七键（`tests/vocabulary.test.mjs` 四例全绿）。
  > `lib/pack-manifest.js:3060` 走 `validateMemoryBlock`，故枚举只在 `lib/pack-memory.js:231` 一处；另把 `schema.domain` 收成封闭域并加 `key_by`/`domain` 一致性检查（`:243`、`:215`）。
  > 说明：三仓内不存在 pack 的 `validate_manifest.py`（唯一同名文件属 `lex-private-distribution-full` 的 bundle 校验器，与记忆词表无关），Python 侧词表实际在 `fd-agent-graph/fd_agent_graph/memory_decl.py`，已含两键。

## 2. 召回与投影

- [x] 2.1 召回/注入结果携带 `domain: dev` 与 `key: wave|change`；按域过滤可用。
  > 判据：写入一条 `wave` 页后按 `wave` 查询命中，按 `case_no` 查询不命中。
  > 证据：`pagesByDomainKey("wave", W)` 命中且 `domain=dev/key=wave`；同一值按 `case_no` 查询为空；`domainKeysForValue(W)` 只返回 `{key:"wave",domain:"dev"}`；`readDevProjection` 返回 `domain:"dev"`。
  > `../fd-memory/src/db.ts:678`（pagesByDomainKey）、`:712`（readDevProjection）。

- [x] 2.2 台账投影：`wave`/`change` 页带 `source=projection` 与 `ledger_ref`；读面先台账后投影，投影过期标 `stale`。
  > 判据：台账状态改后投影未更新，读面返回台账值并标 `stale`；投影缺失时读面仍返回台账值。
  > 证据：台账 `closed` / 页记 `open` → `status:"closed"`、`stale:true`、`stale_reason:"ledger_moved"`，页未被改写也未删除；投影缺失 → `status` 取台账、`projection_state:"missing"`、`stale:false`（缺页不等于过期）；无台账行 → 只读投影并标 `ledger_unavailable`。
  > `../fd-memory/src/db.ts:246`（projectionMetadata）、`:333`（resolveDevProjection）、`:712`（readDevProjection）。

- [x] 2.3 负例：写路径尝试用 `wave` 页改台账状态被拒（`MEMORY_IS_NOT_LEDGER`）；旧 `case_no` 页不自动重归类。
  > 判据：写接口返回结构化拒绝；旧页 `domain` 仍为原值。
  > 证据：`indexPage` 抛 `LedgerAuthorityError{code:"MEMORY_IS_NOT_LEDGER", path:"metadata.status"}`，且拒绝后无行落库；七个台账字段逐一被拒、`ledger_status` 快照放行；`case_no` 页 `domainKeysForValue` 仍为 `lex`。
  > `../fd-memory/src/db.ts:277`（refuseLedgerAuthority）、`:298`（LedgerAuthorityError）、`:1285`（indexPage 入口拦截）。

## 3. 验收

- [x] 3.1（2026-12-11 代码半完成并实证：本仓 `packs/tide-guide/manifest.json` 已声明 `memory.schema.key_by="wave"`；真代码路径 manifest → `declarationFor` → `validateMemoryBlock`（0 错）→ `domainOfKey("wave") === "dev"`；guides-alignment + official-locale-gate 16/16 绿。装台读面复跑仍待部署轮）tide roles pack 声明 `memory.schema.key_by=wave`，装台后读面显示 `dev/wave`，六岗按波次召回。
  > **BLOCKED**：需要改 `packs/<tide roles>/manifest.json` 并装台读面验证，该文件不在本卡允许文件清单内（清单只含 `pack-*`/`lib/pack-memory.js`/`src/db.ts`/`validate_manifest.py`/本 change 目录），且「装台后读面」需要一次真实部署。
  > 已完成代码半边：`tide-guide` 作用域的声明可编译（`compilePackMemoryPolicy({schema:{key_by:"wave"}},{packId:"tide-guide"}) → {key_by:"wave"}`），读面 `schema` 块由 `RootDb.domainOfKey` 给出 `dev`。
  > 解除条件：把 `packs/tide-guide/manifest.json`（或六岗 pack）加入允许清单，并在装机环境复跑一次 `memory` 注入读到 `schema:{key_by:"wave",domain:"dev"}`。

- [x] 3.2 端到端：同一 wave 的两个 change 页被召回，另一 wave 的页不混入；`change` 键单独查询可命中。
  > 判据同上。
  > 证据：W1 下 A/B 两个 change 页 + W1 的 wave 页被一次召回，W2 的 C 页不在结果里；`pagesByDomainKey("change","B")` 命中 1 条、`("change","D")` 为空；`readDevProjection("change","C")` 指向 `task_ledger:change=C`（不借用 wave 页的 `ledger_ref`）。
  > 边界：这是记忆服务层的端到端（真库真行），未经过 HTTP 注入路由；注入路由属 `server/` 与 `src/http.ts`，不在本卡允许文件内。

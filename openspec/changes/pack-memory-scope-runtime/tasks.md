# pack-memory-scope-runtime — Tasks

> 本次实施（2026-12-10，paas 工作树）把三条轴做成 `lib/pack-memory.js` 里的**判定函数**，并交付这份变更点的门 `validate_manifest.py`。
> 页面真正落盘/召回/403 的那一半在 `../fd-memory` 的数据面，不在本仓文件白名单内——逐条标 **BLOCKED** 而不是勾成已完成；
> 详见 `notes/implementation-2026-12-10.md`（含每条的真实输出）。

## 1. 分区解析

- [ ] 1.1 fd-memory：`store.home` 解析到 root 下的 project（`fleet`→shared、`member`→agentId、`person`→owner 根），声明不得携带路径。
  > 判据：三枚举各一写路径断言；`store.home: "d-mypack"` 被拒。

  > 状态：**BLOCKED（paas 半已交付）**。判定器 `lib/pack-memory.js:806 resolveStoreHome`：三枚举→`d/<pack>/shared` / `d/<pack>/<agent>` / `u/<user>`，族不匹配拒收（`store_home_family_mismatch`），地址形态拒收（`store_home_addressed`，含 `d-mypack`）。
  > 证据：`openspec/changes/pack-memory-scope-runtime/tests/store-home.test.js` 12/12；门内每 manifest 跑地址与族探针 `validate_manifest.py:77`（`store_home_address_probe` / `store_home_family_probe`）。
  > 缺口：**落盘路径**在 `../fd-memory`（MCP 写工具的 project 选择），本仓不持有；"三枚举各一写路径断言"需要那里的一条真写用例。
  > 解除条件：fd-memory 的写入按同一判定器选 project，并有真盘用例证明 `d/<packId>/shared` 与 `d/<packId>/<agentId>` 各落一页、`store.home: "d-<pack>"` 在该入口被 403/拒收。

- [x] 1.2 paas `pack-memory.js` 解析出 `declared/effective/enforced` 三态；未声明保持 legacy。
  > 判据：未声明时读面 `effective=legacy`；声明 `member` 时 `effective=member`。

  > 状态：**DONE**。三态在 `lib/pack-memory.js:451 memoryRows`（列由 b9a074d9 引入），本次补单入口组合 `lib/pack-memory.js:1180 describeMemoryScope`（`inForce` / `heldBack` / `write` / `store`）。
  > 判据落点：`legacy` 是**执行**状态，落在 `enforced` 列（`MEMORY_ENFORCEMENT_STATES.LEGACY`）；`effective` 只答"解析成什么"，未声明时仍是平台默认 `fleet`——D4 要的正是这两列分开。声明 `member` 时 `effective=member`、`enforced=member`（只有在传入已接线的 `enforcedBy` 时）。
  > 复跑：`node --test scripts/test-pack-memory-three-state.mjs openspec/changes/pack-memory-scope-runtime/tests/read-face.test.js` → 8/8 + 9/9 绿。

## 2. 读面过滤

- [ ] 2.1 召回按 `read.scope` 过滤：`shared` 只返回 shared，`own+shared` 并集带 `source`，`off` 不注入。
  > 判据：两侧都有页时三档各自断言；`off` 不删除既有页。

  > 状态：**BLOCKED（paas 半已交付）**。过滤判定 `lib/pack-memory.js:943 filterRecallPages`：三档语义、逐条 `source`、未知来源页拒收（不猜）、`off` 返回空但 `candidates` 证明页还在且入参未被改写。
  > 证据：`tests/recall-scope.test.js` 10/10（含三档、`off` 不删、未知来源 drop、预算在过滤之后）。
  > 缺口：召回注入链在 `../fd-memory` 的 digest（paas 只是把 `scope` 透传给 provider，`server/fleet-context.js:608`），本仓没有按页过滤的位置。声明了但没人执行的过滤，正是本变更要消灭的形态，因此不勾。
  > 解除条件：fd-memory 的召回用同一判定器过滤，并有"两侧都有页"的真库用例三档断言。

- [x] 2.2 负例：`read.scope: own` 仍拒收并说明无消费方；预算/排序不因过滤改变。
  > 判据：`own` 红；同一查询在 `own+shared` 下的预算与排序与改动前一致。

  > 状态：**DONE**。`own` 由声明面（`lib/pack-memory.js:201`，`read_scope_unexecutable`）与运行面（`filterRecallPages` 复用同一 validator）**同一处**拒收，错误文本说明"无消费方"。
  > 判据证据：`tests/recall-scope.test.js` 的 `own is refused, not degraded to a neighbouring scope`，以及 `own+shared is byte-identical to the pre-change ladder`（在 budget 0/64/100/1000 四点与改动前算法逐页比对 ids 与已用字符数）；硬截断不回头补小页也钉了一条。
  > 复跑：`node --test openspec/changes/pack-memory-scope-runtime/tests/recall-scope.test.js` → 10/10 绿。

## 3. 写面裁决

- [ ] 3.1 fd-memory MCP 写工具按 `write.authority` 裁决 `target: shared`：`private` 403，`shared` 允许，未声明 legacy。
  > 判据：三档各一写用例；403 错误含 `authority=private`。

  > 状态：**BLOCKED（paas 半已交付）**。裁决器 `lib/pack-memory.js:1034 adjudicateMemoryWrite`：`private`→403（错误文本含 `authority=private`）、`shared`→200、未声明→legacy 放行、无法解释的权威/目标→403（fail-closed）。
  > 证据：`tests/write-authority.test.js` 9/9（三档 + grant 不能放宽 private + 判定自洽性）。
  > 缺口：MCP 写工具在 `../fd-memory/src/mcp.ts`，本仓改不到；没有它，真的 `memory_write_page target: shared` 仍不会被拒。
  > 解除条件：fd-memory 的 `memory_write_page` 调同一裁决（或移植），三档各一条真进程用例，403 body 含 `authority=private`。

- [ ] 3.2 声明与 Grant 冲突取窄：声明 `shared` + 无 pack rw → 403，读面 `effective=none`。
  > 判据：冲突用例断言 403 与读面字段，不只断言 403。

  > 状态：**BLOCKED（组合已交付，数据面未接）**。组合在 `adjudicateMemoryWrite`（`write_authority_grant_narrower`，`declared=shared/effective=none/enforced=denied`）+ `describeMemoryScope`（同一行 `enforced=denied` 进 `heldBack`，不进 `inForce`），`lib/pack-memory.js:1127 deniedSubkeysForGrant` 把 grant 翻译成 `deniedBy`。
  > 证据：`tests/write-authority.test.js` 的 `a grant narrower than the declaration wins…`（同时断言 403 与三个字段）；`tests/read-face.test.js` 的 `declared shared + no pack rw`（断言 403、读面行、`inForce` 不含该键）；门自检 `./validate_manifest.py --self-test`。
  > 缺口：同上——没有真实写入口，403 只是判定器的返回值。
  > 解除条件：3.1 接线后，用一条"声明 shared + 无 pack rw"的真写用例同时断言状态码与读面字段。

## 4. tide 与蓝图

- [ ] 4.1 tide roles/fleet pack 声明 `memory.store.home=member`、`read.scope=own+shared`、`write.authority` 逐岗（conductor/steward=shared，worker/reviewer/verifier=private）。
  > 判据：`validate_manifest.py` 通过；逐岗读面 `enforced` 非 `unverified`。

  > 状态：**BLOCKED（门已交付，声明未落）**。`fleet-packs/tide/tide-coding-fleet/manifest.json:229` 已声明四轴（门内 0 fail）；`fleet-packs/tide/tide-coding-roles/manifest.json:51` 的六个 agent **没有任何 memory 块**，`./validate_manifest.py --profile tide --discover` → **8 fail**（`memory_not_declared`、`profile_pack_mismatch`、6× `profile_role_authority`），逐岗读面是 `declared=— / effective=fleet / enforced=legacy`。
  > 门：`validate_manifest.py`（`--profile tide` 编码 4.1 的矩阵；`--print-declaration` 直接输出可粘贴的声明；`--self-test` 自检红臂）；可通过样例 `openspec/changes/pack-memory-scope-runtime/fixtures/tide-coding-roles/manifest.json`（0 fail）。
  > 缺口：声明要落在 `../fleet-packs`（另一仓，不在本工作树文件白名单）。
  > 解除条件：把 `--print-declaration` 的块并进 roles 包 → `--discover` 0 fail；随后 fd-memory 数据面接线，`enforced` 才是"数据面在执行的规则"而不是门期的判定。

- [ ] 4.2 波次决议与 gate 证据索引写 shared `tide/<wave>`；实施执行史写 own；Blueprint Studio approve/cast 写 shared `tide/blueprint/<id>` 投影，带 `ledger_ref`。
  > 判据：conductor 写 shared 成功、worker 写 shared 403；投影页存在且 `ledger_ref` 指向台账/蓝图记录。

  > 状态：**BLOCKED**。本仓没有这两处写方：波次台账在 tide 的 SQLite（`lib/wave-ledger.js` 只写本地表），蓝图编辑态真源是 Blueprint Studio 的 `blueprints.db`（`../fd-fleet` / studio 侧）。白名单也不含它们。
  > 已就绪的前提：`adjudicateMemoryWrite` 给出 conductor 200 / worker 403 的判定（`tests/write-authority.test.js` 的 per-role 用例）。
  > 解除条件：tide 开波/收波与 gate 证据写入走"写 shared"的调用点、studio approve/cast 写投影页（带 `ledger_ref`），并有一条真库断言 conductor 成功 / worker 403 / 投影页存在。

## 5. 验收

- [ ] 5.1 真起两个成员：A 写 shared 决议，B 在 `own+shared` 下读到且 `source=shared`；B 写 shared 被拒（private）。
  > 判据：见上。

  > 状态：**BLOCKED**。需要 fd-memory 数据面 + 两个真成员的 fleet（本机 8GB、禁 build，且写面/召回都不在本仓）。
  > 解除条件：3.1/2.1 接线后，起 A（`write.authority=shared`）与 B（`private`）两个成员跑一遍：A 写 shared 成功 → B 召回 `source=shared` → B 写 shared 403，全程留真库/真进程输出。

- [x] 5.2 读面三态：声明 `shared` 但 Grant 无 pack rw 时 `declared=shared/effective=none/enforced=denied`，不显示「已生效」。
  > 判据：见上。

  > 状态：**DONE**。`describeMemoryScope`（`lib/pack-memory.js:1180`）的三态 + `isEnforcedValue` 门控：`denied` 是哨兵值，`inForce` 不含该键，`heldBack` 给出原因「grant is narrower than the declaration」。
  > 证据：`tests/read-face.test.js` 9/9（该场景逐字段断言 + 声明未接线时 `unverified` 不冒充生效）；门自检 `./validate_manifest.py --self-test` → `ok self-test: … declared-shared-without-rw reads none/denied …`。
  > 复跑：`node --test openspec/changes/pack-memory-scope-runtime/tests/read-face.test.js && ./validate_manifest.py --self-test`

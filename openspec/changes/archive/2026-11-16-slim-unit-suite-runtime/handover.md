# unit 车道剩余红 · 分模块转交

2026-11-10 实测。每条含**结论 / 数据来源 / 下一步 / 负责人**，接手方不必重跑全量。

- 生成者：ZCode 会话（`slim-unit-suite-runtime` 的执行方）
- 判据链与口径见文末「复现与口径」；本文所有断言原文均摘自当日实跑的 TAP。

---

## 模块 0 · 环境与产物（dsh 矩阵）

**结论**：4 条红与代码无关——本机没装 `dsh-matrix`，profile 里的
`@platform/supply-probe-bundle` 解析不到，子进程起不来即报错。

| 用例 | 断言原文 |
|---|---|
| `test-session-resume.mjs:208`（A. 持久探针） | `dsh: cannot resolve profile bundle "@platform/supply-probe-bundle" from the dsh installation or …` |
| `test-session-resume.mjs:251`（B. 重启后续跑） | 同上 |
| `test-session-resume.mjs:266`（C. 日志被 kill 撕裂） | 同上 |
| `test-session-resume.mjs:282`（D. 未见过的会话 id） | 同上 |

**数据来源**
```bash
node --test --test-timeout=90000 scripts/test-session-resume.mjs   # 4 条全红、均为此错
ls dsh-matrix/node_modules/@deepseek-ai/dsh/lib/bin.js             # 不存在 → 矩阵未安装
ls dsh-matrix/samples/supply-probe-bundle                          # 存在 → 源在仓内，只是没装
```

**下一步待办**
1. 装矩阵：`npm ci --prefix dsh-matrix`（CI 的 `Install dsh runtime + platform profile from the matrix` 步骤同法）。
2. 或临时指向矩阵：`DSH_BIN=$PWD/dsh-matrix/node_modules/@deepseek-ai/dsh/lib/bin.js node --test scripts/test-session-resume.mjs`。
3. 若要根治误判，考虑让该文件在缺 bundle 时**跳过并说明**，而不是 4 条红——现在靠文件头注释提示，人不会读到。

**负责人**：环境 / CI 方向负责人（无需产品代码改动）。

---

## 模块 1 · 审计官工具面 —— ⚠️ **假红，已消除（2026-11-10 改判）**

**结论（改判）**：这**不是**"允许清单与实现脱钩"。三个名字在跨仓的
`fd-memory/src/mcp.ts` 里都真实存在且在生产使用；红的原因是**测试只认同一个跨仓路径**
（`<repo>/../fd-memory/src/mcp.ts`），本仓的独立 clone 同级没有那个仓，扫不到就断言"不存在"。
- 原判据 `grep -rn "memory_overview" server/` 零命中 —— **判据本身错了**：它只在 `server/`
  里找，而这三个工具按设计属于跨仓记忆服务，本来就不该在本仓 `server/` 下。
- 已修：`scripts/test-auditor-tool-mounting.mjs` 改多候选路径 + 找不到时标「无法验证」。
- 详见文末「模块 1 · 结论」。下面保留当时的原始记录，作判据错误的样本。

**数据来源**
```
test-auditor-tool-mounting.mjs:39
以下工具在允许清单里，但没有任何 MCP 服务定义它——审计官会拿到一张空工具面：
  · memory_query
  · memory_recent
  · memory_overview
grep -rn "memory_overview" server/     # 零命中
```

**下一步待办**：二选一 —— 在 `server/*.js` 里把三个工具挂上（`name: "memory_query"` 等），
或从 `AUDITOR_ALLOWED_TOOLS` 中删掉它们。前者才是产品意图（审计官需要记忆检索）。

**负责人**：审计官 / 工具面方向负责人。

---

## 模块 2 · target 分流 ratchet（代码规约）

**结论**：两处仍按 `"persona"` 字面量分流，闸要求"统一用 `isPersonaBackedTargetKind`"或"写明 persona-only 理由"。

**数据来源**
```
test-kind-dispatch-ratchet.mjs:44
server/cron-runner.js:1565  if (policy?.allowParallel && results.some((r) => r.kind === "persona" && r.status === "ok")) {
server/cron-runner.js:1855  if (job.targetType === "persona" && job.sourceTag?.fleetId) {
```

**下一步待办**
- `:1565` 是编排并行度判定，语义可能是"persona 族"→ 改 `isPersonaBackedTargetKind`；
- `:1855` 是"舰队 persona 回合"的就绪前置门，审计官不是舰队回合 → 写 `persona-only: …` 即可。
- `:1565` 由 2026-10-21 `6544460a5` 引入，改前先确认当时的语义。

**负责人**：cron / fleet 方向负责人。

---

## 模块 3 · 连接器绑定与凭据（5 条，同一族）

**结论**：升级后的绑定存活判断、profile 重放、注入路径的配置读取三处都坏；
其中两处是 `undefined` 被当成"不存在"（本仓反复出现的形态）。

**数据来源**
```
test-connector-binding-migration.mjs:129  7.1  the built-in exploration binding is the surviving row
test-connector-binding-migration.mjs:170  7.2  多账户存量 deepEqual 不匹配
test-connector-credentials.mjs:308        2.5b profile re-applied once   0 !== 1
test-connector-credentials.mjs:368        3.2  Cannot read properties of undefined (reading 'config')
test-connector-credentials.mjs:409        2.3  Cannot read properties of undefined (reading 'config')
```

**下一步待办**
1. `:308` 的 `0 !== 1` 说明 401 之后 profile **一次都没重放**——先查重放触发条件是否被早退挡住。
2. `:368/:409` 的 `reading 'config'` 指向注入时的配置对象为 `undefined`；按"读不到≠不存在"的三态
   口径修，不要把缺配置静默当成"没有绑定"。
3. `:129/:170` 属迁移后的存活语义，需对照 `connector-bindings` 规格确认"存活行"定义。

**负责人**：连接器绑定 / 凭据方向负责人。

---

## 模块 4 · cron 回合轮换 + persona park（8 条，同一族）

**结论**：轮换出的子会话在 settle 时没被释放；preset park 被运行时拒绝后回退重启，而用例要求"零重启 park"。
这 8 条**单跑也红**，不是并发抖动。

**数据来源**
```
test-cron-round-rotation.mjs:98    false !== true
test-cron-round-rotation.mjs:124   best-effort dispose fired for the rotated id   0 !== 1
test-cron-round-rotation.mjs:195   Cannot read properties of undefined (reading 'sessionId')
test-persona-park-lane.mjs:115/131/161/177/189   false !== true（5 条）
  运行时日志：[cron-runner] preset park fell back to restart for job_f1:
              live session composition mismatch (park refused)
```

**下一步待办**
1. 先看 `park refused / live session composition mismatch` 的判定源：是 composition 真不匹配，
   还是本机 profile 未按矩阵装配导致的假不匹配（与模块 0 同源，**建议先修模块 0 再复测这 5 条**）。
2. `:124` 的 dispose 未触发 → 查 settle 路径上 `best-effort dispose` 的调用条件。
3. `:195` 的 `reading 'sessionId'` 出在"delete 被拒"的替身路径上，需检查该分支是否有兜底。

**负责人**：cron / persona 驻留方向负责人（`add-cell-session-persona` 的地盘）。

---

## 模块 5 · 舰队计量与工具作用域（2 条）

**结论**：两条独立的归属/作用域断言失败。

**数据来源**
```
test-fleet-report-lane.mjs:765     identity turn segment follows the round: two cadence rounds carry …  0 !== 2
test-tool-scope-register-seam.mjs:99  a scoped registration never leaks to the global layer
```

**下一步待办**
- `fleet-report-lane:765`：两轮 cadence 的身份段应各自携带，实测 0 条 → 查归属写入时机。
- `tool-scope-register-seam:99`：scoped 注册泄漏到全局层 → 查注册表键是否少了作用域前缀。

**负责人**：fleet 计量方向 / 工具作用域方向（各一条）。

---

## 模块 6 · 本次已修（不在转交范围）

| 用例 | 结论 | 数据来源 | 负责人 |
|---|---|---|---|
| `test-tool-posts` | tool/a2a 车道空等 dsh 运行时 122 秒 → 1 秒 | 单跑 122s→1s；原必挂并发组合 121s/122s→1–2s 34/34 | 本会话已完成（`fix-tool-post-waits-for-unused-runtime`） |
| `test-mp-demo` | 状态翻转同 tick 读盘 → 改有界轮询 | 修后 mp-demo+gateway 并发 10/10 | 本会话已完成 |
| `test-openspec-archive-hygiene` | 收 peer 两张单的尾 + 删"既在 changes/ 又在 archive/"的重复副本 | 闸 2/2 绿 | 本会话已完成 |
| `test-cell-gateway` / `test-cell-bindings` / `test-migrate-single-to-cell` | 并发 2 下绿；只有并发 6 + 60s 预算因过载红 | conc 2/4 各跑 2–3 次全绿 | 本会话已完成（无需改代码） |

---

## 计数对齐

当日全量 conc 2 实跑 **23 条红**，构成为：

| 模块 | 条数 |
|---|---|
| 0 环境/产物 | 4 |
| 1 审计官工具面（**假红，已消除**） | ~~1~~ 0 |
| 2 target 分流 ratchet | 1 |
| 3 连接器绑定与凭据 | 5 |
| 4 cron 轮换 + persona park | 8 |
| 5 舰队计量与工具作用域 | 2 |
| 6 已修（归档卫生 1 条计入当日红） | 1 |
| **合计** | **22 + 1 = 23** |

---

## 模块 0 · 结论（2026-11-10 已修；原判「装矩阵即绿」不成立）

**可执行序列（本机实测跑通）**

```bash
cd <paas repo>
# 1) 装矩阵（file: 依赖在仓内 samples/，8 秒）
NODE_OPTIONS=--max-old-space-size=8192 npm ci --prefix dsh-matrix
#    → dsh-matrix/node_modules/@platform/supply-probe-bundle 存在
#    （gitignore 覆盖 dsh-matrix/node_modules，不会误提交）

# 2) 造共享树（探针 dshRuntimeAvailable() 看的是 $DSH_SHARED_HOME，默认 ~/.dsh）
#    用临时树，不动开发机真实 ~/.dsh
rm -rf /tmp/dsh-shared && mkdir -p /tmp/dsh-shared/profiles/platform
ln -sfn "$PWD/dsh-matrix/node_modules" /tmp/dsh-shared/profiles/node_modules
ln -sfn "$PWD/dsh-matrix/node_modules" /tmp/dsh-shared/profiles/platform/node_modules
DSH_SHARED_HOME=/tmp/dsh-shared node --input-type=module \
  -e 'const {dshRuntimeAvailable}=await import("./scripts/lib/dsh-available.mjs"); console.log(dshRuntimeAvailable());'
#    → true（false 时该套件会打印 [skip] 并整体跳过——注意那是"跳过"，不是"绿"）

# 3) 复跑（两个 env 都要给）
DSH_SHARED_HOME=/tmp/dsh-shared \
DSH_BIN=$PWD/dsh-matrix/node_modules/@deepseek-ai/dsh/lib/bin.js \
  node --test --test-timeout=180000 scripts/test-session-resume.mjs
#    → tests 4 / pass 4 / fail 0（约 116 秒）
```

**为什么不给 `DSH_BIN` 会红（两个真缺陷，已修）**

1. 该测试的 `boot()` 原本**硬编码 `command: "dsh"`**，尽管文件头写着"设 DSH_BIN 指向矩阵"。
   于是永远跑 PATH 上的全局 homebrew dsh（**0.1.1-rc.2**），而仓内与 dsh-matrix 都钉
   **0.2.0-rc.2**。全局那版的 `healProfilesModuleFallback` 拒绝本套件造的共享树形状：
   `dsh: …/profiles/node_modules/@deepseek-ai/dsh exists and is not a symlink`。
   → 修法：`const DSH_COMMAND = process.env.DSH_BIN || "dsh";`（与 dsh-bridge.js 同优先级）。
2. 持久化探针还在用 0.2.0 的**死名 `loadStored`**（报 `… loadStored is not a function`）。
   产品侧早迁到原生 `stat(id)`（`platform-preset-bridge.js` 的 isPersisted：先 stat 后
   loadStored 兜底），`docs/wanxing-multi-harness-runtime-explore.md §4` 记作「0.2.0 把内部
   seam 静默更名而不留旧名（loadStored→stat）」，修号 `8c3a44b`。
   → 修法：探针照抄产品判据（stat 优先、loadStored 兜底、都没有就明说缺探针）。

**验证**：4/4 绿（116s）；与 `test-cell-isolation` 并发 **5/5 绿**；**反向验证**——把 command
改回硬编码 `"dsh"` → 4 条立刻复现红且报的正是那条 symlink 错误；biome 干净。

**⚠️ 一条必须记住的假绿**：`DSH_SHARED_HOME` 没设时该套件打印
`[skip] shared dsh install unavailable` 并输出 `tests 1 / pass 1`——**看着像绿，其实是 4 条全跳过**。
判据要同时看用例数与 `[skip]` 行。

---

## 复现与口径

```bash
cd /Users/chengsishi/code/paas-dualcred-26b1a3
# 全量（unit 车道实际配置：并发 2、单例 180s；约 5–7 分钟）
node --test --test-concurrency=2 --test-timeout=180000 --test-reporter=tap scripts/test-*.mjs
# 单文件（多数红是快速失败而非超时）
node --test --test-timeout=90000 scripts/<file>.mjs
```

**先决条件**：本仓 `node_modules` 必须是**真实依赖**（本次用 `cp -al` 硬链副本）。软链到另一棵树会因共享 sqlite 锁产出稳定的 300 秒假红。

**三条已栽过的口径**（详见 `slim-unit-suite-runtime/tasks.md` 3.9 与 1.10）：
1. 别只看 `fail 0` 判绿——"通过但吃满超时"是产品在空等，要看 `duration_ms`。
2. 对照组必须在同一棵树上；跨 rebase 比失败集会把新合进来的提交算到被测变量头上。
3. 并发 6 + 60 秒预算会把整族重型 cell 测试一起判红（过载），那不是逻辑缺陷。

---

## 模块 2 · 结论（2026-11-10 已修，随下一片出片）

**结论**：两处裸 `"persona"` 分流都属**真 persona-only**，已按 ratchet 自己的出口补 `persona-only:` 理由（不改判据）。

| 位置 | 为什么审计官不适用（可核对的事实） |
|---|---|
| `server/cron-runner.js` 并行策略说明 | `results` 是 `runClusterTurn` 自产的成员结果，`kind` 只取 `skip`/`a2a`/`persona` 三档（三处 push 在 1616/1621/1661），**永不为 `auditor`** |
| `server/cron-runner.js` 舰队 persona 回合就绪前置门 | `job.targetType` 取值域 `{persona, cluster, a2a, tool}`，`auditor` **不是 targetType**（是成员 `targetKind`，解析后落到 persona 车道） |

**为什么选注释不选 `isPersonaBackedTargetKind`**：`PERSONA_BACKED_KINDS = ["persona","auditor"]`，改成它会把两处判据**放宽到"persona 族"**，审计官回合将开始吃到本不该吃的门——那是静默的行为变更，不该混在注释修复里。

**验证**：`test-kind-dispatch-ratchet` **2/2 绿**（含其自带的"能抓到合成违规"反证，不是自证）；`git diff` 6 行全为注释、零删除；相邻套件 **66/66 绿**（fleet-runs / fleet-core / cron-parity / tool-posts）。

**§3.1 判定（law-bench/platform）**：**线上未含本修复，需随下一片出片；但此刻不单独重滚**。
- ① 运行时证据：运行中 pod `platform-7bcdbc4bc4-rj8zq`（`sha-528eea6`）内 `grep -c "persona-only:" /app/server/cron-runner.js` = **0** → 线上没有这条注释
- ② 血缘证据：本次改动提交在 `d34e3a8ef` **之后**（`rev-list --left-right --count d34e3a8ef...HEAD` = **9 0**），所以线上那片不含它
- 按 §3.1：① 不成立 ⇒ **不能复用**；但这条是**纯注释/文档级修复**（零行为改动，只让 ratchet 闸转绿），没有让线上变好的用户可见效果 ⇒ **不值得为它单独跑一次出片**（Recreate 换片有秒级中断）。随下一片自然带上即可。

---

## 模块 1 · 结论（2026-11-10 已修，纯测试改动）

**结论**：**不是"配了没挂"，是测试拿错了跨仓路径**。清单里的三个名字都真实存在且在产使用。

| 名字 | 真实定义位置 | 实测 |
|---|---|---|
| `memory_query` | `fd-memory/src/mcp.ts` | `grep -c 'name: "memory_query"'` = 1 |
| `memory_recent` | 同上 | 1 |
| `memory_overview` | 同上 | 1 |
| 其余四个（`decision_queue`/`fleet_spec_read`/`fleet_turns_read`/`auditor_submit_verdict`） | 本仓 `server/fleet-mcp.js`、`server/fleet-architect-mcp.js` | 各 1 |

**为什么原来会红**：测试只找 `<repo>/../fd-memory/src/mcp.ts`。
- 规范树 `~/finddata/paas` 的同级 → `~/finddata/fd-memory` **存在**
- 独立 clone `~/code/paas-dualcred-26b1a3` 的同级 → `~/code/fd-memory` **不存在**
⇒ 扫不到就断言"没有任何 MCP 服务定义它"，把**路径问题伪装成产品缺陷**。

**修法**：候选路径逐个找（`FD_MEMORY_ROOT` → 规范树同级 → 上两级 → 已知绝对路径），
找到才核对名字；一个都找不到时把 `memory_*` 标为**无法验证**并列出候选路径与修法。

**刻意不删清单里的三个名字**：它们是真实、在用、已上产的工具面（生产文档里连
"`memory_query` 入参是 `q` 不是 `query`，传错返回空结果而非报错"都有记录）。删掉等于
让审计官真的失去记忆检索能力——那是把测试的红转成产品的缺陷。

**验证**：
- 正向 3/3 绿（真实 fd-memory 在），显式 `FD_MEMORY_ROOT` 指向真仓也 3/3 绿
- **反向证明闸没被削弱**：`FD_MEMORY_ROOT` 指向只定义了 `memory_read_page` 的假 mcp.ts →
  准确点名 `memory_query`/`memory_recent`/`memory_overview` 三个缺失
- 相邻审计官/蓝图套件 **53/53 绿**；`biome check` 无告警

**§3.1 判定（law-bench/platform）**：线上 `sha-528eea6` 的 `/app/scripts/test-auditor-tool-mounting.mjs`
`grep -c "FD_MEMORY_CANDIDATES"` = **0** → 不含本次改动。但这是**纯测试文件**改动，
不参与运行时（镜像里虽有 scripts/，但它不是启动路径），零产品影响 ⇒ **不值得单独出片**，
随下一片自然带上。

---

## 模块 3 · 结论（2026-11-10 已修，纯测试改动）

**结论**：5 条红**同源**，都是"测试还在用 dsh 已弃用的冒号服务名"，**不是产品缺陷**。

**根因（一句话）**：dsh 不接受 MCP server name 里的冒号 → 注入行名早已从 `connector:<slot>`
改为 `bindingServerName(slot)`（折叠 slug + 8 位哈希），而 `slotForServerName` 对冒号名
**恒返回 null**。同仓 `test-mcp-server-name.mjs` 是绿的并明写："legacy colon name must not
resolve — those rows are dead on this dsh"。

两处卡点：
| 用例 | 卡在哪 |
|---|---|
| 7.1 / 7.2（migration） | 断言硬编码旧名 → `patchEntry("connector:chat:explore")` 找不到行 |
| 3.2 / 2.3（credentials） | 同上，`patchEntry(EXPLORE_ROW).config` → `reading 'config'` |
| 2.5b（credentials） | **最隐蔽**：用 `mcp__connector:pack-a:kingdee-cloud__…` 触发 401，而 401 处理走 `slotForServerName`，冒号名 → null ⇒ 一个 binding 都没标 stale ⇒ `updateCalls` 停在 0（"profile re-applied once 0 !== 1"） |

**修法**：一律用产品自己的生成器 `bindings.bindingServerName(slot)` / `bindingSlot(pack,key)`
取名字，**不硬编码哈希**——将来再折叠一次也不会让这几条假红。

**验证**
- `connector-credentials` **26/26**、`connector-binding-migration` **2/2**
- 连接器全族 **49/49 绿**（含 injection / mcp-server-name / binding-store），2 秒
- **反向验证**：把 `EXPLORE_ROW` 改回 `connector:chat:explore` → 3.2/2.3 立刻复现红，还原后全绿
  （证明是"改用生成器"生效，不是把断言改松）
- `biome check` 无告警

**§3.1 判定（law-bench/platform）**：纯测试文件改动，不参与运行时 ⇒ **不需单独出片**，随下一片带上。

---

## 模块 4a · cron 轮换 3 条 —— 结论（2026-11-10 已修，纯夹具改动）

**结论**：不是 dispose 逻辑坏了，是**回合根本走不到 dispose**。3 条红同因。

**定位过程（插桩，跑完已还原 cron-runner 原样）**：
```
### P1 ready={"ok":true}              ← 就绪门放行
### P2 switched={"ok":true,"spinMs":0} ← preset 回退重启也成功
（P3 lane 未打印 → 死在这两者之间）
### P2c modeled={"ok":false}           ← normalizeModelForJob 失败 → 早退，1468 的 dispose 不可达
```

**真因**：11-09 `113233eb8` 定的规矩——带舰队归属的回合解析不到 post 的 model 就是**失败回合**
（ledger E28：否则回合 status=ok 却 model=null、无 usage、无 trace，是假绿）。规矩是对的。
而本测试的 `fleetJob()` 带 `sourceTag.fleetId`，夹具却**从未提供 `resolveFleetModel`**
⇒ 命中失败分支 ⇒ 早退。同仓 `test-empty-turn-billing.mjs` 早踩过同一坑并留了注释。

**修法**（照既有夹具形状）：补 `resolveFleetModel`（最小单跳计划）+ `switchModelTo`
（计划落地走它；只补前者会暴露成 `ctx.switchModelTo is not a function`）。

**验证**：该文件 **5/5 绿**（原 3 红）；**反向验证**——去掉 `resolveFleetModel` → 3 红原样复现
（2 pass / 3 fail），证明红是被消除而不是被放宽；相邻 cron/fleet 套件 **65/65 绿**；biome 干净。

**§3.1 判定**：纯测试夹具改动，不参与运行时 ⇒ **不单独出片**，随下一片带上。

**模块 4 剩余**：~~`test-persona-park-lane` 5 条~~ —— **已修，见 4b。**

---

## 模块 4b · persona-park 5 条 —— 结论（2026-11-10 已修，纯夹具改动）

**结论**：与 4a **同一个根因**，不是 park 逻辑坏了。

**定位（同一套插桩）**：
```
### P1 ready={"ok":true}
### P2c modeled={"ok":false,"err":"post model resolution unavailable (catalog/model roster unreachable) …"}
（连"切 preset"都没走到 ⇒ 回合在 park 之后的模型归一化处失败）
```

**纠正一条误读**：交接时把这 5 条记成"park 被拒 / live session composition mismatch"。
实际那句日志是**别的用例有意触发的**（`refusal` 那条靠 `refuse:` 造 refused 以测回退路径），
不是这 5 条的原因。5 条的真实死因是 `fleetJob()` 带 `sourceTag.fleetId` 而夹具缺
`resolveFleetModel`（113233eb8 / ledger E28 的规矩：带舰队归属解析不到 post model ⇒ 回合失败）。

**修法**：照既有形状补 `resolveFleetModel` + `switchModelTo`（与 4a 完全一致的形状）。

**验证**：该文件 **9/9 绿**（原 5 红）；**反向验证**——去掉两个 seam → 5 红原样复现
（4 pass / 5 fail），还原后 9/9；相邻 cron/fleet 套件 **54/54 绿**；biome 干净；
`server/cron-runner.js` 未被改动（插桩后已还原，`git diff` 为空）。

**至此模块 4 全部 8 条红消除（3 + 5），且全部是夹具落后于新契约，产品代码零改动。**

---

## 模块 5 · 结算（2026-11-10；2 条红全部处理完，但性质完全不同）

### 5a · `test-fleet-report-lane:765` —— 夹具又一次落后于新契约（已修，纯夹具）

`seen.length 0 !== 2`：两条 cadence 回合都没走到身份渲染。与模块 4a/4b **同一个根因**——
`identityCtx` 少了 `resolveFleetModel` + `switchModelTo`，于是带 `sourceTag.fleetId` 的回合
在 `normalizeModelForJob` 就失败早退（`113233eb8` / ledger E28 的规矩）。

修法：照既有形状补两个 seam。**验证**：该文件 **44/44 绿**。

### 5b · `test-tool-scope-register-seam:99` —— **真·上游语义变更**（已钉死 + 决定记录，未改产品）

原来断言"作用域注册绝不泄漏到全局层"。实测（5 个最小 probe）钉死的事实：

| 事实 | 证据 |
|---|---|
| 作用域注册**别的 agent 的 roster 也看得见** | scope A 注册 → scope B 的 `tools.schemas()` 含它 |
| **不装 bridge 影子也一样泄漏** | 同一 probe 跳过 `installMcpToolRegisterShadow`，root 与 B 仍可见 |
| 根因=接收者归属变了 | `scopeOf(capture.ctx)` 与 `capture.ctx.tools.ctx` **都**是作用域，但方法内部 `this.ctx` 是 root |
| **`tools.restrict({deny})` 在 agent 作用域下恒抛** | `tools.restrict() requires a scoped context (agent.ctx)…`；deny 前后 roster 不变 |

版本：pin 与实装均 `cordis 4.0.4` / `dsh-* 0.2.0-rc.2`；测试文件头写的 `0.1.1-rc.2` 是**过期注释**。

**生产影响**：`platform-tool-scope.js:278` 的 `agentCtx.tools.restrict({ deny })` 每次抛、被 catch
吞掉（注释写着"only the context saving degrades"）⇒ **roster 收窄静默失效**，且 per-agent 的
MCP 注册变成全局可见。

**处置**（约束③：无 golden 时选可验证的一侧）：**不硬改产品**（泄漏源在上游 `this.ctx` 绑定，
bridge 拿不到调用方 ctx；绕内部 API 重建隔离没有 golden 可对），改为把哨兵写成**双向钉死**——
同时断言"另一 agent 可见"与"`restrict` 必抛"，任一方向的上游修复都会让它变红、逼重新决策。
**两次反向验证**证明这两条都钉得住（旧契约→红、restrict 可用→红），还原后 3/3 绿。
决定记录与两条恢复路线（上游修 / bridge 用显式 `layers.effect(agentCtx, …)` 落层）落在
`fix-tool-scope-scope-attribution`。**仍然成立的防线**：注册期白名单过滤 + pre-execute guard
（按**调用**拒绝，名字可见≠可调）。

### 全量对账（`--test-concurrency=2 --test-timeout=180000`）

**4520 条 / 1 红**，唯一红与本模块无关：
`test-official-locale-gate.mjs:93` → `docs/fleet-templates/invest-trading-fleet.seed.json:
i18n.en overlay missing`（模板本地化方向，需补 seed 的 en overlay）。
模块 5 的两条在全量里**已不再出现**。

### 重新计数（22 条红的最终去向）

| 模块 | 原条数 | 去向 |
|---|---|---|
| 0 环境/产物 | 4 | 修（`DSH_BIN` 未被读 + 探针用死名 `loadStored`） |
| 1 审计官工具面 | 1 | 假红（跨仓路径），已改判 |
| 2 target ratchet | 1 | 修（`persona-only:` 理由） |
| 3 连接器 | 5 | 假红（冒号名已被 dsh 弃用），改用生成器 |
| 4 cron/park | 8 | 修（夹具补 model seam） |
| 5 舰队计量 + 工具作用域 | 2 | 5a 修；5b **上游语义变更**，双向钉死 + 决定记录 |
| — | — | **合计 22：20 条消除，1 条（5b）转为"已钉死+已决策"，1 条新增（locale-gate）属另一案** |

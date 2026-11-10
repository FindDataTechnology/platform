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

## 模块 1 · 审计官工具面（允许清单与实现脱钩）

**结论**：审计官人设声明了三个记忆类工具，但**没有任何 MCP 服务定义它们**，审计官实际拿到空工具面。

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
| 1 审计官工具面 | 1 |
| 2 target 分流 ratchet | 1 |
| 3 连接器绑定与凭据 | 5 |
| 4 cron 轮换 + persona park | 8 |
| 5 舰队计量与工具作用域 | 2 |
| 6 已修（归档卫生 1 条计入当日红） | 1 |
| **合计** | **22 + 1 = 23** |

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

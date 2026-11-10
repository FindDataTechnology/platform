# Tasks — slim-unit-suite-runtime

## 1. 量（本单的唯一动作）

- [x] 1.1 测出 unit 步骤的绝对耗时与停摆形态
  - 实证：run 42630983629 的 Unit 一步 **63 分钟**；`--test-timeout=180000` 已生效
    （核过该 ref 的 package.json），故非单条悬挂而是累加
- [x] 1.2 定位成本分布
  - 实证（初量）：489 个 `scripts/test-*.mjs` 里 **58 个**含 `spawnTestServer` /
    `initTaskEngine` / `attachAgentSession`
  - **修正（2026-11-10，更宽正则复扫）**：含任何 `spawn` 形态的是 **73 / 510** 个文件，
    但落在 `test(...)` 体内的 spawn 只有 **26 次** —— 即 spawn 基本是**模块级、每文件一次**。
    附带实测：空壳文件 0.1 s/文件（5 文件串行 0.51s、单文件 0.15s），所以 511 文件全串行
    的进程开销仅 ~1 分钟，**63 分钟里 ~62 分钟是每文件真实的 import + 用例工作**。
    由此"共享 server fixture 摊薄"被证伪（跨文件不可能共享进程），
    真正的杠杆是 `--test-concurrency=1` 的**作用域**。
- [x] 1.3 排除错误解法：`--test-shard`
  - 实证：四文件 TAP 复测，shard 1/2 同时含 browser-lane-artifacts 与 queue-health 的用例
    → 切的是用例列表不是文件列表；已入闸 `test-unit-shard-safety.mjs`
- [x] 1.4 备好量尺 `scripts/profile-unit.mjs`（白名单自动挑 spawn 重的文件；拒绝在无依赖/
      软链依赖的树上跑，因为那会把 sqlite 锁问题伪装成产品红）

- [x] 1.5 实测「慢」已经变成**队列积压**（本单因此从"优化"升为"门禁吞吐上限"）
  - 实证：镜像仓快照 `6f963a019` 的 CI 于 14:46:55Z 起跑、>60 分钟未完成；更新的
    `ffc8168b0` 已 queue 在其后。concurrency=QUEUED + 推送间隔 10–30 分钟 ⇒ 队列只增不减
- [x] 1.6 查清 `--test-concurrency=1` 的来历（决定它能不能缩）
  - 实证：由 `1e3ffc509` 引入，commit 理由是"串行化消并发竞态（614/614 两连绿）"——
    为压掉**一个未点名的子集**的竞态而串了**全部**文件。故它是"最省事的安全选择"，
    从未按文件验证过必要性。
- [x] 1.7 并发对照实验（真实依赖，硬链 node_modules，非软链）
  - 隔离样本 24 文件：串行 20s → 并发 8 **7s（2.9×）**，失败集**完全相同**（3 条既有红）
  - spawn 样本 24 文件：串行 27s / 131 全绿 → 并发 8 **9s**，修前 1 红；
    该红经查是 `test-queue-supersede` 的 teardown 竞态（单跑 3 挂 1），已单独立单修复，
    修后同并发 131/131 全绿
  - 结论：并发不引入不稳定；串行该缩成点名清单
- [x] 1.8 静态排查跨文件争用通道
  - 实证：499 文件**零**写死端口（全 `listen(0)`）；241 文件改 env、25 文件 chdir，
    但每文件是独立进程故**进程内**、跨文件不争用；真正共享的只有写死 `/tmp/…`（12 个）
    与 `~/.dsh`/`os.homedir()`（5 个）
- [x] 1.9 120 文件大批量对照（比 1.7 的 24 文件样本强得多）
  - 串行 `--test-concurrency=1`：**3276 s（55 min）**，30 条红
  - 并发 8：**528 s（8.8 min）**，29 条红 → 6.2×
  - **这两个数要打折**：串行那次与后台 gateway 诊断/验证抢 CPU，并发那次几乎空载；
    可信的干净对照是 1.7 的 24 文件两组。大批量的价值在**失败集**，不在时间。
  - 差集：25 条两边同红；5 条只在串行红（`connector-role-migration` /
    `db-migration-compacted-ledger`，两方向都飘，本身 flaky）；4 条只在并发红，**全在
    `test-agent-serving-billing-park.mjs`**
- [x] 1.10 查实那 4 条"并发新增红"——**不是并发造成的**
  - 实证：该文件全用 `mkdtemp` 根 + `listen(0)`，无共享资源；单跑 3/3 红，抛的是
    `ReferenceError: options is not defined`（`agent-runner/manager.js:1005`）
  - 真因：串行批次跑在 **rebase 之前**，并发批次跑在 rebase 之后，中间合进来的
    `1ac6bb6c5`（出口闸）读了一个 `turn()` 从未有的 `options` 参数 → **每个完成的回合都抛**。
    已单独立单修复并推产（`fix-disclosure-gate-undefined-options`，`57b101309`）。
  - **方法论教训**：两组样本必须跑在**同一棵树**上。跨 rebase 比失败集，差集里混着
    "新合进来的提交"，会把它误判成"被测变量的影响"。这次是差集把我引到真 bug（赚了），
    但同一条路径也能把真 bug 记到并发头上（亏了）。

## 2. 止损（已完成，不属本单）

- [x] 2.1 作业上限 90 → 120 分钟（`a4f162950`）
- [x] 2.2 每用例 180 秒上限（`153631f3e`）

## 3. 后续（未做，等有数据后再定）

- [ ] 3.1 在真实依赖的主树跑 `profile-unit.mjs`，落一份 per-file 耗时榜单
- [x] 3.2 量串行的作用域：把 `--test-concurrency` 抬到 N 逐批找出会红的文件，收缩成显式
      白名单（这条比 3.1 更可能真正解决问题——耗时榜单只答"谁慢"）
      - **结论：全量 520 文件在并发 4 下没有任何并发敏感红，串行不必收缩成白名单**
      - 实证 A（量级）：同一棵树、`--test-concurrency=4` 跑全量
        `scripts/test-*.mjs` → **520 文件 / 4502 条 / 315 秒**，27 条红分布在 14 个文件
      - 实证 B（判别，关键）：把这 14 个文件**用串行重跑**（同一棵树，127 秒）→
        **27 条全红**，即"只在并发下红" = **0 条**。并发没有引入任何一条新红
      - 那 27 条全是既有/环境项：`connector-binding-migration` / `connector-credentials` /
        `cron-round-rotation` / `empty-turn-billing` / `deploy-*` 族 / `persona-park-lane`（park 被拒
        回退重启，dev 机 dsh 组合差异）/ `session-resume` / `tool-posts` 等
      - 由此 3.3 的"独立车道"与 3.4 的"分片"**都不必为并发而做**；若还要做分片，
        唯一理由是单进程内最长那条用例的墙钟，而不是并发安全
      - **仍记录的方法论**：两组样本必须跑在**同一棵树**上（见 1.10）；早期的 120 文件对照
        因夹了一次 rebase 而失效，那一轮的差集只能当线索、不能当结论
      - **先修掉的错误前提**：早先账上写"42 个 spawn 类文件没隔离 DSH_HOME，必须先各自隔离
        才能并发"。**这是错的**——正确判据（碰 dsh 且完全没有 `DSH_HOME:`/`process.env.DSH_HOME`）
        只有 **6 个**，且实测并发跑完真机 `~/.dsh` **零改动**（marker + `find -newer` 为空）
      - 顺带：这一轮为拿到干净对照，曾起过一次全量串行，10 分钟只跑完 349 条 → 全量串行约 2 小时，
        与 1.1 的 63 分钟同量级，**这就是"串行即墙钟"的直接体感**，也是本轮不再等它的原因

- [ ] 3.3 按 3.1/3.2 处理最慢的几个：简化 boot（**不再需要"必须串行的独立车道"**，见 3.2）
- [ ] 3.4 若最终要分片：按文件列表切 + 「已执行文件并集 == 全集」断言
- [x] 3.5 `test-agent-serving.mjs` 的 5 条 deploy 用例**挂住不返回**（不是慢）——**已修**
      `3.2/3.3 author deploys a version` / `3.2 non-author … refused` / `3.3 unpublish warns` /
      `budget: the deploy route …` / `notify: the deploy route …`
      - **判据一：是挂住不是慢**。失败时长精确等于我给的上限（60s→60009ms、90s→90007ms），
        测试器报 `Promise resolution is still pending but the event loop has already resolved`
      - **先纠正一条错判**：账上曾写"夹具设了 `reassuranceDelays=[10,20]` 但 seam 没生效，
        仍在跑生产 90s 阶梯"。**错了**——日志打的是 `deploy reassurance re-toggle ok (+0s)`，
        seam 正常工作（`packs.js` 的 `...cfg` 展开确实带到了 `deployToRegistry`）
      - **真因（已修，`fix-deploy-response-scope-and-swallowed-rejection`）**：
        ① `deploymentBindings` 在 `try` 块内 `let` 声明、响应体却在块外引用 →
        **每次部署构造响应时抛 `ReferenceError`**；② 路由是 `void withDeployLock(...)` 且
        `next.catch(()=>{})`，async 处理器的拒绝**无人接收** → 响应永不发出 → 调用方永久等待。
        一行作用域错误被"吞掉拒绝"放大成静默挂起，所以才既无断言也无日志
      - **修后**：该文件 **71/71 绿、12–13 秒**（原 ~496s），连跑 3 次一致；相邻部署套件 21/21、
        pack 路由 22/22 全绿
      - 排查配方（留给下一轮，别再重走）：同用例搬出 `node:test` 用裸 node 跑（排除运行器）→
        钩 `res.writeHead/write/end`（排除传输层）→ 给 `void xxx(...)` 加 `catch` 打印（现出真栈）
      - 它原本吃掉 unit 约 12% 的时长（5 条 × 90s），修完这部分时长直接消失
- [x] 3.6 把 3.2 的结论兑现成 CI 上的实际收益
  - `package.json` 的 `test:unit` 改为 `--test-concurrency=${UNIT_TEST_CONCURRENCY:-1}`
    （默认仍 1，行为不变；这是一个一行的开关，不是把判断藏起来）
  - `ci.yml` 的 Unit 步骤设 `UNIT_TEST_CONCURRENCY: "2"`——该 runner 是 2 核，2 进程＝一核一个，
    不超额；注释里写明实测数据与"退回 1 也只改这一行"
  - 闸 `test-unit-shard-safety.mjs` 相应改写：不再钉死 `=1`，改为钉「并发必须显式给出」
    （字面量或带数字默认的环境缝）——node 不给参数时默认 os.availableParallelism()，
    会把 2 核 runner 静默超额，这才是要点
  - **并发暴露的唯一一条真竞态已修**：`test-mp-demo` 在状态翻转的同一 tick 里读盘断言
    demo 数据目录已删，而删除由子进程退出处理器异步完成 → 改成有界轮询（20×250ms）。
    修后并发 3 下 `mp-demo` + `cell-gateway` 10/10 绿
  - 实测三档（同一棵树，全量 520 文件）：并发 1 ≈ 2 小时（10 分钟只跑到 349 条）/
    并发 2 **502s / 28 红** / 并发 4 **315s / 27 红**；失败集差集只有上面那一条
- [x] 3.7 并发 2 的第二轮复跑（修完 mp-demo 竞态之后，同一棵树）
  - 516s / 4503 条 / **26 红**；上一轮（修前）28 红。**mp-demo 与归档卫生闸都不再红**
    （后者是因为我把 peer 的全勾单收了尾）
  - 红**集**有抖动：本轮少了 `test-fleet-runs`、多了 `test-migrate-single-to-cell`；
    这两个都单跑 3/3 绿，也都在"4 文件并发"里 0 红 —— 说明它们是**墙钟/顺序敏感**，
    不是与某个特定文件争共享资源
  - 排除了一条传染假设：全量跑完 `~/.dsh` 里**没有任何文件被改**（`find -newermt -3h` 为空），
    所以不是"某个测试污染真机 dsh home 导致后面全红"
  - 结论：那 ~26 条是既有的负载敏感用例（串行也红），是 unit 车道绿不起来的真正原因；
    与并发无关，也不是本单能靠调并发解决的。要绿得逐个把它们改成"有界轮询+可判定等待"
- [x] 3.8 把 unit 车道那 ~26 条红**分诊**——结论推翻了"都是负载敏感"的预期
  - 方法：三轮全量（并发 2 两次、并发 4 一次）的红集求并集 → 16 个文件 → **逐个单跑**
    （`--test-timeout=90000`，单跑即最干净的对照）
  - **单跑绿（5 个，属负载/顺序敏感，本单该修）**：`test-tool-posts` /
    `test-fleet-runs` / `test-openspec-archive-hygiene`（已因收 peer 的尾而绿）/
    `test-mp-demo`（已由 3.6 的有界轮询修好）/ `test-migrate-single-to-cell`
  - **单跑也红（11 个，是实质失败，不属"并发"也不属"抖动"）**：
    `test-empty-turn-billing`（正则不匹配）/ `test-official-locale-gate`
    （`docs/fleet-templates/invest-trading-fleet.seed.json`）/ `test-connector-credentials`
    （profile re-applied once）/ `test-connector-binding-migration`（内置探索绑定未存活）/
    `test-fleet-report-lane` / `test-persona-park-lane`（park 被拒回退重启）/
    `test-cron-round-rotation` / `test-tool-scope-register-seam`（scoped 注册泄漏到全局）/
    `test-session-resume`（`dsh: cannot resolve profile bundle "@platform/supply-probe-bundle"`）/
    `test-auditor-tool-mounting`（`memory_overview` 在白名单里但**没有任何 MCP 服务定义它**）/
    `test-kind-dispatch-ratchet`（`server/cron-runner.js:1565` 与 `:1855` 按 `"persona"` 直接分流）
  - **两条 ratchet 类已定位到出处**：`cron-runner.js:1565` 来自 10-21 的 `6544460a5`；
    `memory_overview` 在 `server/` 下**零处定义**（`grep -rn` 空）——白名单与实现脱钩，
    审计官会拿到空工具面
  - 结论：unit 车道变绿的前置不是并发，是这 11 条**实质红**（各属对应方向的所有者）；
    本节仅分诊与留证，不代改
- [x] 3.9 **推翻 3.8 的一处归类**：`test-tool-posts` 不是"负载敏感"，是**单跑就白等 120 秒**
  - 3.8 的分诊用 `--test-timeout=90000` 判它绿——但那次是"用例最终通过、只是吃满时长"，
    我的判据只看 `fail 0`，没看耗时，所以归错了类
  - 真因：`runCronJobTurn` 的"续期后就绪等待"没按 target 分流，`tool`（确定性 MCP 调用）
    与 `a2a`（远端回合）也等满 `RUNTIME_READY_WAIT_MS = 120s`。已修在产品侧
    （`fix-tool-post-waits-for-unused-runtime`，`c99b3910a`）：单跑 122s → **1s**
  - **教训**：判"某条红是不是负载/抖动造成"时，不能只看 `fail 0`，必须同时看该文件的
    `duration_ms`——"通过但吃满超时"和"通过且快"是两件完全不同的事，前者往往就是产品在空等
- [x] 3.10 剩余两条的复现结论（都试过了，结论不同）
  - `test-fleet-runs:328`（`'partial' !== 'ok'`，settle: late downstream re-open）：单跑绿、
    并发红，是**被测状态机在负载下的真竞态**，归 fleet 方向，不是等待纪律问题
  - `test-migrate-single-to-cell`：**在即将上线的配置下复现不出来**——conc 2 与 conc 4
    各跑 2–3 次全绿；只有推到 conc 6 + 60 秒预算才红，而那一轮红的是**整族重型 cell 测试**
    （`cell-bindings`、`cell-gateway` 一起撞 60 秒），属过载不是逻辑缺陷。故不在本单改它
  - **一条给 CI 的边界提醒**：重型 cell 测试（要真起 dsh 子进程，单次 boot 8–12s）对
    CPU 竞争很敏感——本机在 load 3–11 时 `test-cell-gateway` 单跑也会冲到 314s（另一轮
    2/3 绿）。conc 2 在 2 核 runner 上每个进程约得一核（与 conc 1 的单进程同量），
    配合 180 秒的单例预算应当够；但**若 CI 上看到 cell 族超时，第一个动作是回退并发到 1**，
    不要去改那些测试
- [x] 3.11 `test-fleet-runs:328`（`'partial' !== 'ok'`）——机制合理但**未证实**，如实交账
  - 判定链已查明：`fleets-db.js` 的 `finalizeRun` 是
    `status = turns === 0 ? "open" : okCount === turns ? "ok" : okCount === 0 && failedCount > 0 ? "failed" : "partial"`，
    所以 `partial` 只能是"**有 turn 行但不是 ok**"（或 turns>1 且有非 ok）。测试本身是**同步**的
    （`ledger.end(...)` 后立刻 `settle`），单线程不可能被插队
  - 最合理的机制：引擎是**模块级单例**、fleet DB 每测换新库，上一轮遗留的队列任务跑在新库上，
    把 turn 行记进 `origin` 里那个 run（本文件全用 `f_run`）→ 下个测试的 settle 多一条非 ok
  - **但没有证实**：6 路并发下 A/B（加/去 `afterEach(engine.idle())` 各 4 轮）**两边都是 0 红**，
    该压力条件不触发原故障；只有全量 conc 2 一次（带 drain）是绿，而先前三次全量（无 drain、
    树更旧）是红——树也变了，属"倾向"不属根因。已在提交信息里如实标注，未记作"已修"
  - 保留排空的原因：结构上本来就该有（`test.after` 已在做同一件事），成本近零，且单跑 26/26、
    并发与全量下均未引入新红
  - **要钉死它的前提**：必须在"能复现的树"上带探针跑（老树 + 无 drain + 全量 conc 2），
    现在树已往前走了，复现成本高于收益 → **归 fleet 方向，本单不留悬案**

## 4. dsh 运行时口径与守卫（2026-11-11）

- [x] 4.1 复现并定性 4 条 unit 红：**运行时代际错配**，非产品缺陷、非夹具落后
  - 分批全量（522 文件 / 14 批 / conc 2）：**4542 条 / 4533 过 / 4 红 / 0 cancelled**，
    4 条全在 `scripts/test-session-resume.mjs`——A 报 `persisted session not detected`，
    B/C/D 报 `Cannot read properties of undefined (reading 'slice')`
  - 按文件头给的两个 env 复跑（`DSH_BIN`→dsh-matrix + `DSH_SHARED_HOME`）→ **4/4 绿**
    （20150 / 37159 / 24641 / 36262 ms），红随即消失 ⇒ 定性成立
  - **为什么红得像断言问题**：`dsh-profile.js:599` 的 `RUNTIME_NODE_MODULES` 在**模块加载时**
    由 `DSH_BIN` 派生；未设则退回本仓 `node_modules`（缺 `@platform/supply-probe-bundle`，
    它只在 `dsh-matrix` 里）。共享树又默认取真实 `~/.dsh`（本机是遗留 **0.1.1-rc.2** 全局安装）
    ⇒ 0.2.0 运行时配 0.1.1 共享树，子进程在深处炸，错误文本只指向断言
- [x] 4.2 套件自解析**钉住**的运行时（不再依赖"本机碰巧装了什么"）
  - 顺序 `DSH_BIN` → `./dsh-matrix` → `~/.dsh-matrix`，命中即写回 `process.env.DSH_BIN`
    （**必须早于** `dsh-profile.js` 的 import，见上条模块加载点）；三者皆无则**大声 skip** 并
    打印 `npm ci --prefix dsh-matrix`，不再拿 PATH 上的野生 dsh 跑出 4 条指不明的红
  - golden = 矩阵锁（ADR-0007/0023 单一版本真相），与镜像 `/opt/dsh` 同代
- [x] 4.3 套件 HOME 隔离：共享树在 TMP 内用矩阵树自建
  - `profiles/node_modules` 与 `profiles/<name>/node_modules` 直接链到冻结矩阵树（镜像形态），
    不再借用真实 `~/.dsh`；`process.env.HOME` 一并指向 TMP
- [x] 4.4 `linkProfilePinnedModules()` 清理加 `resolvesInside()` 守卫（禁穿透删除/写入）
  - 病根（实测事故）：清理按**路径**操作，`<moduleDir>/@deepseek-ai` 若是指向另一套安装的
    符号链接，`rmSync`/`symlinkSync` 就落在**对面那棵树**上。真实 `~/.dsh` 的
    `profiles/platform` 在 00:49:14 被整体重写、`profiles/platform/node_modules/@deepseek-ai`
    在 00:54:10 被**清空**
  - 守卫覆盖三处（poison 删除、stale 删除、link 写入），判据是"解析符号链接后父目录仍在
    `moduleDir` 内"，证明不了就拒绝并告警——拒绝只损失一次补齐，错删要赔别人的安装
- [x] 4.5 新增 `scripts/test-dsh-profile-link-guard.mjs`（3 条，符号链接场景）
  - ① decoy 安装（真目录 + 哨兵文件，经符号链接可达）既不删也不写，链接仍是链接；
    ② 真实 `~/.dsh` 的路径集在运行前后不变（**深度 6**——事故就发生在第 6 层，
    浅 4 层的快照前后完全相同、会假绿）；③ 真实目录下链接照建（守卫不得把功能关掉）
- [x] 4.6 按原代重建被清空的 `~/.dsh` 平台层四包
  - `schemastery` 3.18.1 / `dsh-session` / `dsh-tools` 0.1.1-rc.2 → homebrew 嵌套树；
    `dsh-sdk-jsonrpc-server` **0.0.1-rc.5**（与 CI 注释记载的旧 bootstrap 同代）→ homebrew 顶层
  - `dshRuntimeAvailable()` 由 `false` 恢复 `true`

### 决定记录（硬约束③：口径取可验证更严的一侧）

1. **运行时以矩阵锁为准**，不以"PATH 上的 dsh"或开发机遗留 home 为准。三者皆无时选择
   **大声 skip 而非 4 条假红**：skip 有 `[skip]` 行与修复命令，假红只有误导。
2. **共享树必须与运行时同代**，且属于套件自己（TMP）——借开发机 home 等于让测试依赖
   一个不受控、不可复现的全局状态。
3. **路径操作前先证明"仍在自己的目录内"**。这是更严的一侧：拒绝一次清理只花一次 re-link，
   错删一次要赔别人一棵树，而且现场（错误文本）指向别处。

### 回滚点（硬约束②；本单不涉及多消费者共享的计费/授权列）

- 守卫只**跳过**越界改动，不改任何列、不改任何写库路径。回退 = 还原 `dsh-profile.js` 里三处
  `if (!resolvesInside(moduleDir, link))` 调用；反向验证已做：摘掉守卫 → 新测试 **2 红**，
  其中一条正是 `the decoy's schemastery was deleted THROUGH the symlink`（与真实事故同形）
- 运行时解析回退 = 删掉套件里的 `PINNED_RUNTIME` 段（回到 PATH dsh，那 4 条会退回红）
- 环境侧改动（`~/.dsh` 平台层四包）是**恢复**而非新配置；若需回到"被清空"的状态，删掉这四个链接即可

### 验收记录（2026-11-11，全部实测）

| 项 | 判据 | 结果 |
|---|---|---|
| 原 4 条红 | `node --test scripts/test-session-resume.mjs`（**不带任何 env**） | **4/4 绿**（17923 / 35410 / 22863 / 35013 ms） |
| 守卫正向 | `node --test scripts/test-dsh-profile-link-guard.mjs` | **3/3** |
| 守卫反向 | 三处守卫改 `if (false)` 后复跑 | **2 红**（含穿透删除），`cp` 还原后字节一致、3/3 |
| 回归窗口 | 原报红整批 40 文件（conc 2） | **298/298 过 / 0 红**（原 4 红） |
| 邻近套件 | `link-guard` + `dsh-profile-links` + `dsh-template-closure` + `tool-scope-register-seam` | **8/8** |
| 真实 home 不变 | 运行前后 `find ~/.dsh -maxdepth 6 \| sort` 对比 | **diff 为空** |
| 探针 | `dshRuntimeAvailable()` | `false` → **`true`** |
| lint / 凭据 | `biome check`（4 文件） / `git diff` 关键词扫描 | 干净 / **0 行** |

**本单仍未完成的部分（如实标注）**：`3.1`（在真实依赖的主树跑 `scripts/profile-unit.mjs` 出 per-file
耗时榜）、`3.3`（按榜单简化最慢几个的 boot）、`3.4`（若最终要分片才做）依旧 `[ ]`，
故**本单不满足归档条件、不做 `openspec archive`**——按归档卫生闸自带的
逃生口，留一条未勾任务并写明原因即可，闸不会因此报红。§4 是**运行时口径的收口**，不是整单完成。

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
      - **2026-11-16 判不出（不是通过）**。工具本身的两道门都解开了：它拒软链
        `node_modules`（`lstatSync(nm).isSymbolicLink()` ⇒ 退 2，理由是这些套件写 sqlite
        store、借来的依赖树会和别的东西共用同一个 DB），而本机 `.cache/paas-ci` 的
        `node_modules` 正是指向 `finddata/paas/node_modules` 的软链 ⇒ 用
        `git worktree add --detach ~/.cache/paas-prof HEAD` ＋ `cp -Rc`（APFS clonefile）
        造了一棵隔离的**真依赖**树：实测 2:22 / 87683 文件 / 两侧文件数相等 / `df` 余量反而
        多 2GiB（COW，写入不回流源树）。依赖也没漂：`package-lock.json` 自 2026-11-10 未变、
        主树 11-13 装过（`package.json` 不同不算漂移，lock 相同即依赖集相同）。
      - **卡住的是可用窗口，不是工具**：① 这台机 8 核 / 8 GB，跑的时候 swap 已用
        **5436MB/6144MB**、pageouts 107 万、load 16 ⇒ 同一个文件两次量的差是 3.3 倍
        （`test-agent-delegation-a2a.mjs` 11179ms → 36159ms）；② 期间另一会话正在跑全量串行
        套件（`node --test --test-concurrency=1 --test-timeout=180000` 全套），两边都按字母序
        过同一批 spawn 类文件 ⇒ 撞固定端口、耗时与 `FAILED` 都测成互相干扰。已改为排队等它退了再量，
        但即便排队，膨胀仍在。
      - 已得样本（**只覆盖字母序前 10 个文件，不能当榜单**）：ok 5 条 11.2s/139.5s/78.8s/14.9s/48.1s；
        FAIL 5 条 27.2s/32.1s/**229.5s**/75.3s/**301.2s**。FAIL 那几个不是"贵"而是
        **失败前的超时**（见 3.3）。
      - **它自己没有 per-file 超时**：`execFileSync(process.execPath, ["--test", file], {stdio:"ignore"})`
        不带 `timeout` ⇒ 一个挂住的文件会把整榜永久卡死（实测 `test-cell-gateway.mjs` 单跑 7 分钟
        无输出）。判"卡住"只能 `ps -Ao etime,args | grep "node --test scripts/"` 看当前是哪个文件。
        `unit-shard.mjs --run` 那条路是有 `--test-timeout=180000` 的，这里没有。
      - **复跑配方**（等机器空下来或换一台）：`git worktree add --detach <dir> HEAD &&
        cp -Rc <主树>/node_modules <dir>/node_modules && cd <dir> && node scripts/profile-unit.mjs`；
        76 个文件、串行、单进程。别在别人的全量跑在飞时开量。
      - **2026-11-16 晚：卡住的那个工具缺陷已修，剩下的只是机器**（`scripts/profile-unit.mjs`，
        提交 `7403db462`）。原实现 `execFileSync(..., {stdio:"ignore"})` **不带 `timeout`**，所以
        上面那句「判卡住只能 `ps` 看是哪个文件」是当时的唯一办法；现在给了
        `PROFILE_UNIT_TIMEOUT_MS`（缺省 300s）逐文件切断、**超时记 `TIMEOUT` 而不是 `FAIL`**
        （前者「没跑完」、后者「跑了并失败」，后续动作相反），并按**进程组**杀
        （`detached: true` + `process.kill(-pid)`——`node --test <file>` 会把文件 fork 成子进程，
        只杀直接子进程等于没杀）。自证 4 条 + 两条红证（删 `timeout:` ⇒ 挂到 60s 外层上限才失败；
        把「信号＝超时」改成恒 `fail` ⇒ 前两条转红）。
      - **同一轮实测的两条读法**（这次是「真依赖树 + 独占」也逃不掉的）：
        ① 榜单里的 `FAIL` **不一定是真红**——`scripts/test-agent-studio-validate.mjs` 在连跑里
        25.0s `FAIL`，单独跑 **5/5 通过 / 16.4s**（前一个重文件 `test-agent-runner` 刚退，
        端口与负载还没落定）⇒ **榜单里的 FAIL 要单跑复核一次才算结论**；
        ② 「量一次就算数」仍然不成立：同机 load 6.6–7.5 下 `test-agent-delegation-a2a`
        **34.5s / 37.9s**、`test-agent-runner` **122s / 142s**，两次差 16%——量级可信、
        精确值不可比。所以本轮**仍不勾**这条：工具可用、配方可复跑，但「一份能当决策依据的
        耗时榜单」需要一台空机器，而任务原文要的是榜单本身，不是「工具能跑」。
      - **2026-11-17：把「机器不空」这个前提拆掉了 —— 量 CPU，不量墙钟**（`3be41ce9c` /
        `6d979ff13`）。`/usr/bin/time -p -o <tmp>` 包住每个文件取 user+sys（整棵子进程树），
        它几乎不随负载移动：同一夹具上自旋 2s ⇒ **cpu 1.93s / wall 8.8s**、纯等待 2s ⇒
        **cpu 0.47s / wall 3.0s**（墙钟被负载吹 4 倍，CPU 没动）。
      - **第一批可用读数（load 9→18 下跑的前 9 个文件，cpu 列有效）**：
        `test-agent-runner` cpu **6.94s** / wall **144.5s**（**×21**）、
        `test-catalog-preset-restart` 5.91 / 145.7（**×25**）、`test-bots-event-wake` 6.25 / 138.8（×22）、
        `test-app-pairing` 10.46 / 92.2（×9）、`test-cell-containment` 3.28 / 83.5（×25）、
        `test-cell-bindings` 2.66 / 54.1（×20）、`test-agent-delegation-a2a` 2.5 / 38.3（×15）、
        `test-agent-studio-validate` 1.49 / 26.2（×18）、`test-archive-mcp` 1.97 / 15.7（×8）
        ⇒ **九个文件合计 cpu 41.5s、wall 739.8s，放大 17.8 倍**。
      - **这条读数比任何排序都重要**：这个套件的成本**不是算，是等**（起子进程、轮询就绪）。
        所以「slim」的正确方向是**少起/更快就绪 + 并行（等待可以重叠，CPU 不能）**，
        而不是把断言写快——单看墙钟榜单会把人引去优化计算，那几乎改不动任何一个数。
        工具现在同时打两个榜（`最贵（按墙钟）`／`等待放大最多（wall÷cpu）`），就是因为这两种
        文件的修法相反。
      - **那四条 `FAIL` 逐条复核过了，结论不是一个**（都单跑过，也都做了 A/B）：
        - `test-agent-studio-validate` ⇒ **5/5 通过 / 16.4s**，纯负载假象。
        - `test-bots-event-wake` ⇒ **pass 3 / fail 0**，同上，清掉。
        - `test-cell-bindings` ⇒ 单跑仍红，**但改前那份同样红**（`git show d1b975060^:`）
          ⇒ 不是收编引入的。真因是产品缺省 `DSH_INIT_TIMEOUT_MS=30s` 短于实测冷启
          （参考机 33.8s，8 核满载更久）：日志 `initialize timed out after 30000ms`、
          cell 终局降级、模型名册永不出现，而断言文案是「the cell must report its model
          roster」——一句看起来像产品坏了的红。外围注入 `DSH_INIT_TIMEOUT_MS=240000`
          后名册立刻到达、测试推进到最后一条断言，成因就此坐实。已把预算钉进夹具
          （握手 120s、两处轮询 60s/30s → 120s，**断言一条没改**），`f65a30c03`，
          实跑 pass 1 / fail 0。产品侧「缺省 30s 低于实测冷启」**不是静默故障**：
          `RequestTimeoutError` 被判 transient（`server/runtime-boot.js:37`），有界重试阶梯
          （max 6、10s 指数、上限 300s）会把它兜回来——所以这是「慢机要多等一会儿」，
          不是「冷 cell 必死」。
        - `test-cell-containment` ⇒ 单跑仍红，而**改前那份 16s 通过**——这条是收编引入的
          真缺陷：新加的就绪门等 `/api/ready` 的 200，而 200 要求 `ctx.ready.dsh`
          （`server/routes/misc.js:399`），这份夹具却**故意不给 provider**
          （`LLM_API_KEY: ""`，注释写着「审计不为用不了的 dsh 初始化付钱」）⇒ 门在等
          夹具自己刻意不给的信号。已改判「boot 已落定」（200／`503+dshInitError`／
          `503+queue.degraded`，后两者是端点自己文档化的 settled 形状），并把失败信息
          补成「最后三次探针的 status + 正文前 160 字」——这次失败时子进程日志是空的，
          「从没落定」与「探针自己坏了（端口/头/fetch 抛错）」在输出上完全同形。
          `aaa635e8f`；落定窗口 60s→180s（冷启 ~34s + 重试阶梯会把落定点推过一分钟）
          `9f9bd3eae`。**两条分支都实跑过，不留「没被行使的判据」**：ready 档默认环境
          连跑两次 RC=0；degraded 档有一次默认环境实跑就落在降级上（`[note] boot
          settled DEGRADED …: initialize timed out after 30000ms` 之后
          `✓ containment: all writes landed under the cell's data roots`）。
          **一处错推论当场纠掉（同日）**：我先写「`DSH_INIT_TIMEOUT_MS` 在 `server/` 里
          没人读 ⇒ 设 3000 没缩短握手」——前半句只在我 grep 的那个目录里为真，它在
          仓库根 `dsh-bridge.js:74`（`Number(process.env.DSH_INIT_TIMEOUT_MS) || 30_000`，
          `docs/agent-runtime-lifecycle.md` 有档位表）。实测 `DSH_INIT_TIMEOUT_MS=3000`
          的报文就是 `initialize timed out after 3000ms` ⇒ 它确实生效；那次 60s 窗口里
          看到 `dshInitError:null` 的原因是**桥自己内部重试还没 reject**，落定点落在
          60–180s 之间（同一组旋钮换 180s 窗口就落定了）。另记：`DSH_INIT_TIMEOUT_MS=3000
          + DSH_BOOT_RETRY_MAX=0` 这一臂落定降级后 server 随即不可达（审计打 `fetch
          failed`）⇒ 它能证明「门会落定」，不能证明「降级态下审计可跑」——后者只有默认
          环境那一次实测能给。
      - **一条读法**：同一批 `FAIL` 里「负载假象」「我自己引入的」「早就存在的环境红」
        三种混在一起，只有 A/B（拿改前那份在同一负载下跑）能分开；而「改前也红」不等于
        无事——它可能是今天才暴露的环境红（bindings），也可能是真缺陷（containment 那道
        200 门），得看红在哪一行。
      - **2026-11-17（续）：全量 77 个 spawn 重文件首次量完**（`PROFILE_UNIT_JOBS=3`
        `d84573587`，真依赖树 `/tmp/wt-prof-full` @ `origin/main`）：
        **wall 9578.7s（3 并发）/ cpu 344.4s ⇒ 放大 27.8 倍**，ok 62 / fail 12 / timeout 3。
        CPU 分布：**≥10s 只有 6 个，1–10s 58 个，<1s 10 个**；而**墙钟 ≥300s 的有 8 个**
        （`cell-bindings` 400.7s、`facet-marketplace-repo` 403.4s、`mp-demo` 375.8s、
        `tool-posts` 352.8s、`turn-dispatch-navigation` 459.4s，加三个撞 900s 预算的
        `cell-isolation` / `test-server` / `workspace-boot`）——**这 8 个全是「起真 cell 或
        真服务」那一族**。所以靶子不是「算得慢」的文件，而是「起一次完整 cell/服务」的次数；
        优化断言在整份榜单上几乎改不动任何一个数。
      - **15 条未通过逐条串行复核（`PROFILE_UNIT_JOBS=1`，同一工具、同一棵树）= 10 条是
        并行争用假红、5 条真红**：`test-cell-isolation` 并行 909s 超时 → 串行 **46.31s cpu /
        100.1s 通过**；`test-agent-studio-validate`、`test-fleet-core`、`test-fleet-report-lane`、
        `test-fleet-turn-mandate`、`test-gateway-sessionless`、`test-mc-bridge`、
        `test-onboarding-hosted`、`test-pack-marketplace`、`test-mp-demo` 同理全部转绿。
        真红 5 条：`test-cell-gateway`（23.98s cpu / 115.5s FAIL）、
        `test-migrate-single-to-cell`（12.71s / 118.0s FAIL）、`test-mp-single-auth`
        （2.16s / 18.9s FAIL）、`test-test-server`（**串行仍 1007.1s 撞 900s 预算**）、
        `test-workspace-boot`（**串行仍 936.6s**）——后两条当时判成「无人值守下会挂死的文件」。
        **这句判错了，当场订正（同日）**：这 5 条是在**同一棵克隆依赖树**里复核的，而换到
        「`origin/main` 检出 + 同源依赖」重跑，**4 条全部转绿**——
        `test-workspace-boot` **5.3s / 15 全过**、`test-test-server` 6/0、
        `test-migrate-single-to-cell` 1/0、`test-mp-single-auth` 20/0。
        ⇒ **只有 `test-cell-gateway` 是真红**，而且病根不是「文件会挂死」，是
        「重启后的 cell 只给 10s 等会话帧」：`waitForCell(...,"running")` 只证明进程在，
        重启的 cell 还要再付一次完整 dsh 启动（~34s 冷启、满载 >60s）⇒ 快机器上过、慢机器上
        必红。已改判「先 `waitForCellReady`（120s）再轮询帧（10s→60s）」，断言一条未改，
        干净树 3/3 通过（`cf9a03b91`）。
        **这一课比榜单本身重要**：**「串行复核」并不等于「环境正确」**——我两次复核都跑在同一棵
        克隆依赖树上，于是把 4 条依赖版本漂移造成的假红读成了「真红、值得立项」。
        判「真红」的最后一步必须换到**依赖与提交同源**的树；本工具的守卫只核「直接依赖是否
        解析得到」，**核不出「版本对不对」**，而那种漂移的表现就是文件级 FAIL、且耗时看着正常
        （不是半份依赖那种秒级崩溃），所以它既不触发守卫也不像环境红。
      - **首次那轮读数整份作废，原因值得单记**：`cp -Rc` 拷 1.7G `node_modules` 还没拷完
        就开了跑，而当时的守卫只判「`node_modules` 不是软链」——那时它是个**真目录、只是
        半份**，守卫照过；77 个文件里 40+ 个在 6–8s 内 FAIL、CPU 0.6–0.9s，读起来完全像
        「套件坏了」。拷完（480 条 / 1.7G，与源一致）后 `test-archive-mcp` 单跑 11/11 通过 /
        20.7s。已把守卫改成「**依赖是否完整**」：逐条核 `package.json` 的
        `dependencies` + `devDependencies` 能否解析，缺一个就退 2 并点名（`88ca9f911`；
        红证＝只放 `package.json` 的空 `node_modules` 立刻报「36 direct dependencies are
        missing」）。**读数字先看 CPU 有没有量到**：整轮 CPU 全是零点几秒就是进程在 import
        阶段就死了，那不是性能数据。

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

- [x] 3.3 按 3.1/3.2 处理最慢的几个：简化 boot（**不再需要"必须串行的独立车道"**，见 3.2）
      - **结论：最贵的那几个不是 boot 慢，是夹具的 20 秒健康窗口；因此"简化 boot"这条不做**
      - 判据一（是等待不是计算）：`scripts/test-cell-gateway.mjs:107` 硬写
        `for (let i = 0; i < 80; i++) { … await sleep(250) }` ⇒ **20 秒**预算，
        超时报 `gateway never became healthy`。实测把这份临时副本改成 240 次（60 秒）后，
        `idle reaping is off by default` 与 `SIGTERM shuts down gracefully` **当场转绿**
        （108.7s / 30.5s），只剩最长那条撞到每用例 180 秒上限 ⇒ 该文件 301 秒里绝大部分是
        **等健康**，不是 boot 工作量。
      - 判据二（不是单个文件的毛病）：同一段 20 秒循环在仓里有 **8 份拷贝**——
        `test-cell-gateway.mjs:115`、`test-cell-bindings.mjs:119`（实测 229.5s FAIL）、
        `test-gateway-sessionless.mjs:148`、`test-onboarding-hosted.mjs:160`（30 秒）、
        `test-session-share.mjs:150`、`test-mp-auth.mjs:123`、`test-mp-demo.mjs:241`、
        `test-app-pairing.mjs:371`（注释里已经记过一次 CI 上的同型失败
        `CI run 42477779338: "server on 3659 never became healthy"`）。同族于
        「同一逻辑有 ≥2 份拷贝就别再逐缝打补丁」，正解是收成一个共用守卫（窗口可由环境变量覆盖），
        不是给某一份加秒数。
      - **本轮不动手的理由（不是没结论）**：8 份都改，而我只能验证其中 3 个 `cell-*`
        （其余的 `mp-*` / `session-share` / `app-pairing` / `onboarding-hosted` 单跑各要分钟级），
        CI 又还停摆 ⇒ 改完没法验，等于把「未验证」写进主线。已把判据、实测数与 8 个落点写在这里，
        接手的下一步是「收成一个 helper + 逐文件跑通」。
      - 顺带否掉一条旧读法：这些 FAIL 不是"文件坏了"——同一个文件在空载机上 boot 约 1-2 秒，
        20 秒已经宽 10 倍；本机之所以过不去，是 swap 已用 5.4GB/6.1GB 时子进程冷启被拖长。
        **别为了让它变绿把缺省预算抬高**：那等于给真故障多留 40 秒。
- [x] 3.4 若最终要分片：按文件列表切 + 「已执行文件并集 == 全集」断言
      - **已由归档的 `2026-11-13-shard-unit-suite-on-github` 实现，两半都在**：
        ① 按文件列表切＝`scripts/unit-shard.mjs` 的 `UNIT_DIRS` 并集（`--shard N/8`、`--list`），
        并明写「never `--test-shard`」（那是切**用例**不是切文件，`test-unit-shard-safety.mjs` 钉了禁令）；
        ② 并集断言＝`scripts/test-unit-shard-coverage.mjs:129`
        `assert.deepEqual([...flat].sort(), [...files].sort(), "${count} shards: union must equal the suite")`，
        同文件第 54 行还断言「每个声明目录必须贡献文件、且没有任何单元文件来自别处」，
        CI 里由 `--check-artifacts shards` 真正跑它。
      - 本轮复核：`node --test scripts/test-unit-shard-coverage.mjs` 与
        `scripts/test-unit-shard-safety.mjs` 均为绿（8 条 + 3 条）。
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

**本单收口状态（2026-11-16 更新，替换此前那句「不满足归档条件」）**：`3.4` 已由归档的
`2026-11-13-shard-unit-suite-on-github` 实现并复核（两闸 11 条全绿）⇒ 勾选；`3.3` 的结论是
**不做**——最贵的那几个文件贵的不是 boot 工作量，而是 8 份拷贝的 20 秒健康窗口（实测放宽到
60 秒后两条当场转绿），正解是收成一个共用 helper，理由与 8 个落点都写在该条正文；
`3.1`（per-file 耗时榜）**保持未勾**，因为本机没有可用测量窗口（8 GB / swap 已用 5.4/6.1 GB /
load 16，同一文件两次量差 3.3 倍），复跑配方已写进该条正文。

按归档卫生闸的逃生口，未勾的 `3.1` 带 `归档豁免` 留痕即不报红 ⇒ **本单可归档**。
原句「本单不满足归档条件、不做 `openspec archive`」在 3.3/3.4 已有结论后已不成立，留着会
让下一个人以为还有两件事没决定。

## 归档豁免

- **归档豁免：2026-11-16 `3.1` 是测量任务，本机当前没有可用测量窗口**。8 核 / 8 GB，跑的时候
  swap 已用 5436MB/6144MB、pageouts 107 万、load 16 ⇒ 同一个文件两次量差 3.3 倍
  （`test-agent-delegation-a2a.mjs` 11179ms → 36159ms）；期间另一会话的全量串行套件还在飞，
  两边按字母序过同一批 spawn 类文件、撞固定端口。在颠簸里量出来的榜单会被当成「谁慢」的结论，
  比不量更坏（同「判不出不是通过」）。**复跑配方、已得 10 个文件的样本、以及它自己没有
  per-file 超时这一条，都写进了 3.1 正文**；下一个可执行动作明确，不需要重新调研。
- 该豁免**会自然过期**：换一台空闲机器（或等 CI 恢复后在有 2 核预算的 runner 上）跑一次
  `profile-unit.mjs` 即可勾掉，届时本段随之删除。

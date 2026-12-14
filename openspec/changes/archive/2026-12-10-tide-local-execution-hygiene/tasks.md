# Tasks

> Tick = 本机真跑过并附证据（path:line + 复跑命令）。`[~]` = 代码完成、本机跑不起来
> ——后面跟 BLOCKED 与本机原因（含解除条件）。
> 本机基线：**无 node_modules**（`ls node_modules` = 0 项），facet CLI 依赖树还含
> `.ts`（`packages/core/src/lib/surfaces.ts`），node 20 不能直接加载 → 任何需要
> facet 入口 / dsh-sdk / express / better-sqlite3 / biome 的"真跑"在本机不可执行。

## 1. 统一临时资源工具与注册表

- [x] 1.1 新增 `lib/temp-registry.mjs`：
  - `withTempDir(fn)` / `withTempDirSync(fn)`：创建 `facet-` 前缀临时目录 → 执行 fn → finally 递归删除（含异常/早期 return）
    → `lib/temp-registry.mjs:315` / `:333`
  - `registerTempDir(path)` / `registerChildProcess(child)`：内存 Set + 持久化 `~/.facet/temp-registry.json`
    → `:259` / `:279`（`persist()` 读-改-写 + rename 原子落盘，只动自己 pid 的行；无行时删文件不留空壳）
  - 进程钩子：`exit`/`SIGINT`/`SIGTERM` 遍历清理目录、杀进程；启动时清理 24h 遗留
    → `installHooks()` `:230`、`cleanupAll()` `:198`、`cleanupStale()` `:374`
  - 单测：`withTempDir` 早期 return/throw 仍清理；进程 SIGINT 触发清理
    → `node --test lib/temp-registry.mjs` → `# tests 15 / # pass 15 / # fail 0`
    （含「early return 仍清理」「throw 仍清理」「SIGINT → 清理 + exit 130」「孤儿子进程被下次启动扫掉」）

## 2. acp-drive.mjs 全面迁移（优先级最高）

- [x] 2.1 ledger/log/task 文件改用 `withTempDir`，完成后整体清理（无残留 ledger/log/task 文件）
  → `scripts/acp-drive.mjs:210`：`withTempDir` 包住整个 attempt 循环，`ledger` 与 `task-*-retry*.txt` 都落在 `runDir` 内（`:211`）；循环改成**返回退出码**、`process.exit()` 放在 finally 之后（`:265`）——回调里 exit 会跳过 finally
  → 真跑：`FACET_KEEP_TMP=1` 一轮 → ledger 保留且含 attempt/attempt-end/check/exhausted 事件；默认一轮 → `$TMPDIR/acp-drive-*`、`acp-out-*.log` 都没有，`~/.facet/temp-registry.json` 也不留空壳
- [x] 2.2 `spawn("/tmp/run-worker-tracked.sh", ..., {detached:true})` 改为非 detached 或注册 PID 进注册表，父进程退出时自动杀掉
  → 保留 detached（卡住时要 `kill(-pid)` 打整个组）但**注册**：`registerChildProcess(child, { group: true })` `:115`；exit / error 两条路径都 `unregisterChildProcess` `:179`/`:188`
  → 真跑：SIGTERM → exit 143、SIGINT → exit 130；两种信号下 run dir 与 stub worker 都归零
- [x] 2.3 单测：并发 50 回合随机中断 → 无残留文件、无僵尸进程
  → `node /tmp/tide-hyg-checks/acp-drive-concurrency.mjs` → 最后一次运行（终版代码）：
    `rounds 50 / workersUpAfter3_5s 50 / runDirsBefore 50 / exitCodes {130: 40, SIGKILL: 10} / runDirsAfterInterrupts 10 / survivorsAfterInterrupts 0 / runDirsAfterStartupSweep 0 / survivorsAfterStartupSweep 0`
    `PASS 50 rounds — 40 SIGINT: every run dir removed, every worker killed, exit 130. 10 SIGKILL: 10 run dirs survive (uncatchable, by design; 6 of them still had a registry row) and the next startup sweep removes all of them (swept 60 paths, killed 0 pids).`
  → 附注：`/tmp/run-worker-tracked.sh` 是外部脚本、本机没有；检查用 `FACET_ACP_LAUNCHER` 指向 stub worker（`:68`），被测链路（spawn → 注册 → 看门狗 → 清理）不变

## 3. facet.js verifyHarnessRound 迁移

- [x] 3.1 `verifyHarnessRound` 用 `withTempDir` 包裹，temp 目录保证清理（含早期 return/throw）
  → `facet/cli/facet.js:3596`：`return withTempDir(async (work) => {…}, { prefix: "facet-key-round-" })`
  → 真跑（函数体从 facet.js 原样抽出执行）：opencode 起不来（20.1s 后 early return）、不支持的 target（early return）、成功回合、挂起被 SIGINT 四条路径跑完，`$TMPDIR/facet-key-round-*` 计数都回到 0
- [x] 3.2 `spawn(..., {detached: true})` 改为注册进全局子进程集合；opencode server kill 纳入注册表（已有 finally 补全）
  → 探针 `registerChildProcess(child, { group: process.platform !== "win32" })` `:3701`，`finish()` 里 unregister `:3702`；`opencode serve` 注册 `:3647`、finally kill 后 unregister `:3668`；`facet board` 的服务子进程也注册 `:6866`、`stop()` 里先 unregister 再 SIGTERM（`:6872`，保住优雅退出）
  → 真跑：SIGINT 打断挂起探针 → exit 130、dir 归零、探针 `alive=0`
- [x] 3.3 单测：并发 20 探针并发中断 → 无残留 `facet-key-round-*` 目录、无孤儿子进程
  → `node /tmp/tide-hyg-checks/verify-round-concurrency.mjs` → `12/12 checks passed`（E 项：20 并发全部返回裁决、残余 0）
  → 附注：CLI 入口本机起不来（无 node_modules + 依赖树含 `.ts`），检查用 brace-matching 从 `facet/cli/facet.js` **原样抽取**该函数执行，不是手抄副本

## 4. 其余脚本迁移

- [x] 4.1 `lint-changed.mjs`：`mkdtempSync(tmpdir())` → `withTempDirSync` 或补 `finally rmSync`
  → `scripts/lint-changed.mjs:83` 注册 + `:231` 的 finally 里 `rmSync(materializedDir)`；`process.exit` 留在 finally 之外（exit 不跑 finally）
  → 真跑：`node /tmp/tide-hyg-checks/lint-changed-concurrency.mjs` → `PASS 10 concurrent lint-changed runs: 10 biome invocations all judged a materialised tree (10 distinct dirs), and none of those dirs survives — 0 lint-changed-* left in tmpdir`（stub biome 记到 10 个不同 temp 目录 = 10 次都真进了 materialize 分支）
- [~] 4.2 `probe-concurrent-turn-close.mjs`：两个 `mkdtempSync` 同理
  → 已合并成**一个** root（`probe-close-<6>`）装 home+ws，`registerTempDir(root)` `:141`、finally `unregisterTempDir(root)`+`rmSync` `:322-323`（原来两个 `mkdtempSync` 在 try 之外，`startDummyLlm()` 一抛就漏）
  → BLOCKED（真跑）：本机无 `@deepseek-ai/dsh-sdk-client` / dsh 矩阵树，脚本 import 即失败，只做了 `node --check` + 代码审查。解除：`npm i` 后 `node scripts/probe-concurrent-turn-close.mjs`，再看 `$TMPDIR/probe-close-*` 为空
- [~] 4.3 `e2e-meeting-agent.mjs` / `e2e-broadcast-inbox.mjs` / `probe-concurrent-turn-close.mjs` 等：补 `finally` 清理
  → `e2e-meeting-agent.mjs:27` 注册 + `:94-95` finally 清理；`e2e-broadcast-inbox.mjs:38` 注册 + `:52-55` try/finally（原来只有 happy path 那句 `rmSync`）
  → BLOCKED（真跑）：`express` / `better-sqlite3` 未安装，两个脚本本机 import 即失败。解除：`npm i` 后各跑一次，检查 `$TMPDIR/e2e-mtg-*`、`$TMPDIR/bc-e2e-*` 为空

## 5. 启动清理钩子

- [x] 5.1 `lib/temp-registry.mjs` 导出 `cleanupStale()`：启动时扫描 `tmpdir()` 下 `facet-*`、`acp-drive-*` 等前缀，超过 24h 未访问自动删除
  → `lib/temp-registry.mjs:374`（TTL 由 `FACET_TEMP_TTL_HOURS`，默认 24）；扫描口径 = `STALE_PREFIXES` `:63` + `MKTEMP_SHAPE /^facet-[A-Za-z0-9]{6}$/` `:76`
  → **刻意收紧**：裸 `facet-*` 不整片扫——本机 `/tmp/facet-e2e` 这类 1.4GB 手搭夹具不是 mkdtemp 形状，`facet help` 不该把它删了。单测 `isSweepableName` 的 4 条断言钉住这条（`:658`）
  → 真跑：`node --test lib/temp-registry.mjs`（TTL 两条 + 活目录不被扫 + 孤儿子进程被扫掉）
- [x] 5.2 `facet` / `tide` / 各脚本入口调用 `cleanupStale()`（极低开销，异步不阻塞）
  → `facet/cli/facet.js:6920`（isMain 第一句，`facet tide …` 也经过这里）、`scripts/acp-drive.mjs:209`、`scripts/lint-changed.mjs:148`、`scripts/probe-concurrent-turn-close.mjs:118`、`scripts/e2e-meeting-agent.mjs:22`、`scripts/e2e-broadcast-inbox.mjs:31`
  → 附注：`scripts/tide.mjs` 不在本次文件允许清单内，未加调用；`facet tide` 入口已覆盖

## 6. 验收（真跑）

- [x] 6.1 并发 50 个 `acp-drive` 回合随机中断 → `tmpdir()` 无残留文件、无僵尸进程
  → 见 2.3 的 PASS 行：50/50 起 worker，40 SIGINT 全清（exit 130），10 SIGKILL 由下次启动清扫兜底，幸存 worker 0
- [x] 6.2 并发 20 个 `facet verifyHarnessRound` 中断 → 无残留目录、无孤儿子进程
  → 见 3.3 的 `12/12 checks passed`（函数体原样执行；CLI 入口本机不可启动，原因见文件头）
- [~] 6.3 并发 10 次 `lint-changed` / `probe-close` 等脚本 → 无残留临时目录
  → `lint-changed` 10 并发 **PASS**（4.1）；`probe-close` / 两个 e2e 脚本 BLOCKED：本机缺 `@deepseek-ai/dsh-sdk-client`、`express`、`better-sqlite3`，import 即失败。解除：`npm i` 后各跑一轮并检查 `$TMPDIR/{probe-close,e2e-mtg,bc-e2e}-*`
- [x] 6.4 发送 SIGINT 中断运行中的 tide 回合 → 临时资源全部清理、无句柄泄漏
  → `acp-drive` 回合 SIGINT：exit 130、run dir 归零、stub worker 归零（2.2）；`verifyHarnessRound` SIGINT 同形状（3.2）。tide 真派发链路本机不可跑（同 6.2 原因）
- [~] 6.5 `openspec validate tide-local-execution-hygiene --strict` 通过；archive 前备份 specs；archive 并提交
  → BLOCKED：本机无 `openspec` 可执行文件（`command -v openspec` 空），且本轮明令不提交/不合并，archive 属提交动作。解除：在有 openspec CLI 的机器上 `openspec validate tide-local-execution-hygiene --strict`，archive 交给 Tide 闸门收口

## Workflow follow-up

- [x] 新增 `lib/temp-registry.mjs` 进公开包闭包检查（build-facet-tide.mjs）
  → `scripts/build-facet-tide.mjs:47`；真跑 `node scripts/build-facet-tide.mjs --out /tmp/tide-hyg-checks/facet-tide-out` → `built … (26 files)`，shipped 副本再 `node --test …/lib/temp-registry.mjs` → 15/15
- [~] 环境变量 `FACET_TEMP_TTL_HOURS`（默认 24）可配置 TTL，文档进 README
  → 变量已实现并单测（`lib/temp-registry.mjs:91`、`# Subtest: cleanupStale honours FACET_TEMP_TTL_HOURS`）；README 不在本次文件允许清单内，未改。三个旋钮（`FACET_TEMP_TTL_HOURS` / `FACET_KEEP_TMP` / `FACET_TEMP_SWEEP=0`）写在模块头 `lib/temp-registry.mjs:19-22`

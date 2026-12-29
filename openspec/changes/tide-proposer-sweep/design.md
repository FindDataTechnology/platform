# Design: tide-proposer-sweep

## Context

提案岗回合的载体被归档（2026-12-15）之后，launcher 仍每 2h 点名它。
「载体没了」本身不是 bug——归档是正常生命周期；bug 是**点名方不读证据**：
它既不问「缺口信号还在不在」，也不问「被点名的 change 目录读不读得到」。
于是每拍产出一个注定读不到 proposal 的 worker。

本 change 把判决从 shell 字符串里搬到可单测的函数里，并给「载体不在」留一条
不依赖 change 目录的确定性退路。

## Goals

- 一拍要不要起回合，由一个纯函数给出，且能对着真实台账复算。
- 载体可读/不可读两种世界都能起回合（后者退到脚本，而不是派空卡片）。
- launcher 侧只剩后台、重入锁、timeout 三个纪律，判决不写在 shell 里。

## Non-Goals

- 不重启 `depthGaps/storyGaps/evidenceGaps` 三条纸面轴（2026-12-20 development-lanes 已退场）。
- 不接管 `tide-run-backlog.mjs` 的派发/plan 校验逻辑。
- 不改台账、不改派发判据、不改正式规格层。

## Decisions

### D1 闸只认 `gaps` 轴（`LIVE_AXES = ["gaps"]`）

`scripts/tide-proposer-sweep.mjs` 的 CLI 传 `retirePaperAxes: true`，只有
「缺蓝图领域」会真正产出 change；三纸面轴即便非空也会立刻 `axis: none` 空转。
闸若按四轴点火，就会出现「闸说该跑、脚本 0 产物」——判决与消费者口径分家，
正是本次病灶的同构复制。三轴仍读出来放进 `--json`，只作观测。

代价与约束：将来若重启某条纸面轴，`LIVE_AXES` 必须与 `roundPlan` 同一 commit 改
（`scripts/tide-proposer-gate.mjs` 头注释已写明这条约束）。

### D2 世界二分：`mode: round | script`

- 载体 live（`openspec/changes/tide-proposer-sweep` 可读）→ `round`：沿用既有卡片回合，
  worker 真能读到 proposal/tasks。**不再带 `--force-redo bl-<change>`**——那是
  「整 change 占位卡」时代的语法；载体有 `tasks.yaml` 后按卡派发（`bl-<change>--1.1` …），
  对不存在的占位卡 id 做 force-redo 只会新增一条失败行。
- 载体缺失（只有 archive 副本）→ `script`：直接跑 `tide-proposer-sweep.mjs`（确定性立账），
  再 `tide.mjs drive --first-dispatch` 点火。**绝不**再派「目录不存在」的卡片回合。

判据用 `carrierDirExists()`：只认 live 目录；归档副本刻意**不**算可读（读了也读不到那两份文件）。

### D3 `force` 逃生口，不写进默认路径

`TIDE_PROPOSER_FORCE=1` → 判决恒 `run`（人工厚立案回合，persona 要求的
「先审计后新增」需要能手动拍）。默认路径不看它：`scripts/tide-launch.sh` 不会自己打开。

### D4 入口脚本而不是长 shell 字符串

原行是一段 5 行转义 shell 字符串，条件是 `[ -d "$PROP_WT" ]`，判决入口不可测。
拆成 `scripts/tide-proposer-round.sh` 后：`bash -n` 可验、`TIDE_PROPOSER_CHANGE` /
`TIDE_PROPOSER_WT` / `TIDE_PROPOSER_BATCH` / `TIDE_PROPOSER_CAP` 全部显式，
launcher 只保留 `maint_run proposer "bash \"$REPO/scripts/tide-proposer-round.sh\" \"$REPO\"" 7200`
（`$D` 是 dispatch 目录没有脚本副本，脚本随仓走 `$REPO/scripts/`）。

### D5 `invokedAsScript` 按 realpath 比较

2026-12-21 实测的坑：入口用符号链接路径跑闸时 `import.meta.url` 已是 realpath 而
`argv[1]` 还是链接路径，等值比较落空 ⇒ `main()` 静默不执行、stdout 空行、日志只剩
`gate: `。改成 `realpathSync` 双边比较，并加一例单测（经链接调用必须真跑）。

## Risks / Migration

- **风险**：提案回合被闸挡下后，若真缺口出现而台账没写新事件，回合会一直 skip。
  缓解：`skip no_ledger_event` 与 `skip no_gaps` 是两个不同 reason，launcher 日志逐拍留痕；
  人工可用 `TIDE_PROPOSER_FORCE=1` 拉起。
- **迁移**：无需数据迁移。旧的 `--changes tide-proposer-sweep` 行被本 change 替换；
  台账里既有的 `bl-tide-proposer-sweep` failed 行不再被 force-redo（点火入口已经改道）。

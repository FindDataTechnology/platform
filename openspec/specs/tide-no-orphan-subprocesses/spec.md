# tide-no-orphan-subprocesses Specification

## Purpose
2026-12-22 19:05 本机实测 4 个孤立 node (vitest N) 进程： PPID=1、PGID=6805（泵的 slot-worker 进程组），LSTART=18:10:41，cwd 为 paas-tide-pump-wt-drive-component-library-base-ui-wt/packages/facet-components； sample 显示单进程 physical footprint 2.1G，4 个进程在主线程 uncaught exception 报告循环里空转，直到 19:06 人工 kill -TERM 才释放；当天 swap 已用到 91%。

## Requirements

### Requirement: 超时必须清理整棵子进程树

Tide 通过同步命令执行器启动验收命令或 `tide-regate.mjs` 时，MUST 在 POSIX 上让子命令
自成进程组，并在超时、取消或父执行器收到终止信号时，对进程组与启动时采集的 PPID
后代发送 `SIGTERM`，宽限后发送 `SIGKILL`。执行器 MUST NOT 按进程名、路径前缀或用户
目录扫描杀进程；只清理自己创建的进程树。执行器 MUST 在返回前确认子进程与其后代已退出，
不得把 `PPID=1` 的孙子进程（如 `npm`/`vitest` fork worker）留在系统里。

#### Scenario: 验收命令超时后孙进程消失
- **WHEN** 一条 `command-succeeds` 验收命令在 workspace 中启动一个再拉起长期运行孙进程的脚本，
  且 `timeoutMs` 设为 1–2 秒
- **THEN** `evaluateAcceptance` 返回该判据未通过（false/unknown，不得为 pass），
  且该孙进程在返回前已被终止（`process.kill(pid, 0)` 抛 `ESRCH`）

#### Scenario: 无关进程不被误杀
- **WHEN** 同一用户下另有一个无关的长期运行进程（不同进程组）在测试期间存活
- **THEN** 清理验收命令超时树后，该无关进程仍存活

### Requirement: acceptance 执行保留同步契约并接入安全执行器

`packages/facet-acceptance/src/acceptance.js` 的 `command-succeeds` 与 `output-contains`
命令分支 SHALL 使用进程树安全执行器执行 `sh -c cmd`，保留 `assertion.timeoutMs`
（默认 120_000ms）、pass/fail/unknown 语义及 stdout 捕获语义；`evaluateAcceptance`
MUST 保持同步函数签名，不把调用方改为 async。`facet/acceptance/acceptance.js`
MUST 继续是包源码的字节副本或 re-export shim，现有 relocation 测试必须保持绿。

#### Scenario: output-contains 超时也清理
- **WHEN** 带 `command` 的 `output-contains` 判据超时
- **THEN** 命令子树被清理，判据不因超时输出而误判 pass

#### Scenario: 既有判据语义不回退
- **WHEN** 运行 `packages/facet-acceptance/src/acceptance.test.mjs` 与
  `test/acceptance-command-spelling.test.mjs`
- **THEN** 全部既有测试通过，`command`/`target` 两种拼写与 exit code 判定不变

### Requirement: auto-regate 超时清理进程树且预算对齐

`scripts/tide-run-backlog.mjs::runAutoRegate` SHALL 通过进程树安全执行器运行
`tide-regate.mjs`；超时或取消时 `tide-regate` 及其拉起的 `sh`/`npm`/`vitest` 子树 MUST
全部被清理。派发前预检保持有界（默认 60s，可用环境变量覆盖）且失败只表示预检未确认；
结算后的自动 regate 超时预算 MUST 不小于该卡验收命令 `timeoutMs` 之和加宽限（下限 120s、
可配置上限），不得再以固定 60s 切断默认 120s 的验收命令。`runAutoRegate` 返回 shape
MUST 保持 `{ ran, code, output, reason }` 且不抛异常。

#### Scenario: auto-regate 超时杀假 regate 孙进程
- **WHEN** 用短超时调用 `runAutoRegate`，目标脚本（或注入的 fake `tide-regate`）启动一个
  长期运行孙进程并挂起
- **THEN** `runAutoRegate` 返回超时原因（`signal:*` 或等价）且孙进程已退出，无残留

#### Scenario: 既有 auto-regate 单测保持绿
- **WHEN** 运行 `node --test scripts/test-auto-regate.mjs`
- **THEN** 开关、角色选择、argv 形状、禁跑/失败不抛等既有断言全部通过

### Requirement: runner 信号退出清理活跃 turn 进程树

`scripts/tide-run-backlog.mjs` 的 runner 在收到 `SIGTERM`/`SIGINT`/`SIGHUP` 或
`uncaughtException` 时，SHALL 在释放 claim、关闭会话与关闭 wave 之前，对仍活跃的
`runWatchedTurn` 子进程组及其后代执行 `SIGTERM`→宽限→`SIGKILL` 清理。正常的回合超时、
零产出判死与 steward 探针行为 MUST 保持不变。

#### Scenario: runner 被 SIGTERM 时活跃 turn 树被收掉
- **WHEN** 一个测试 fixture 以 `runWatchedTurn` 启动会再拉起孙进程的长时间命令，
  然后对 fixture 进程发送 `SIGTERM`
- **THEN** fixture 退出后其子进程与孙进程均不再存活，且无 `PPID=1` 的 Tide 派生子进程

#### Scenario: 正常 steward 探针仍生效
- **WHEN** 运行 `node --test scripts/test-steward-probe.mjs`
- **THEN** 零产出判死、真产出不被杀、硬超时兜底、descendantPidsOf 等既有测试全部通过

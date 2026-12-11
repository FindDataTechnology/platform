# ci-pipeline Specification

## Purpose
The offline continuous-integration gate: a GitHub Actions workflow that, on every pull request and push to `main`, runs lint (Biome), `web/` typecheck, unit tests, locale parity, the production web build and the offline `fast` Playwright project in order, on a toolchain-pinned runner with no secrets, paid LLM gateways or live-service reachability, so correctness regressions are caught before merge.

## Requirements

### Requirement: Continuous integration runs all offline gates on every pull request
The project SHALL provide a GitHub Actions workflow triggered on `pull_request` (any branch) and `push` to `main` that runs: lint (Biome), typecheck (`web/` `tsc --noEmit`), unit tests (`test:unit`), locale parity (`check:locales`), production web build (`web:build`), and the offline E2E `fast` Playwright project. Every step MUST complete without secrets, network access to paid LLM gateways, or reachability of the deployed live service.

The gates SHALL be organised as jobs whose dependency graph expresses what actually constrains what, not as one serial chain: lint/contracts/typecheck/locales/build run in one job; the unit and e2e lanes each run as a **file-list shard matrix** in parallel with it; and each sharded lane SHALL have exactly one aggregating job (`unit-coverage`, `e2e-budget`) whose verdict covers the lane as a whole. A lane's verdict SHALL be reported once, by its aggregating job — never per shard, so that one shard's local green can never stand in for the lane.

#### Scenario: pull request opens
- **WHEN** a pull request is opened or updated
- **THEN** the CI workflow SHALL run all six gates and report a combined status
- **AND** the unit and e2e lanes SHALL each be sharded across runners, with one aggregating job per lane deciding that lane's verdict

#### Scenario: push to main
- **WHEN** a commit is pushed to `main`
- **THEN** the CI workflow SHALL run the same gates

### Requirement: CI environment matches the toolchain constraints
The CI workflow SHALL install Node 25 and npm 11 (lockfile requirement), skip `postinstall` resource building via `PLATFORM_SKIP_WEB_BUILD=1` and `PLATFORM_SKIP_BUNDLE=1`, build `web/dist` explicitly before E2E, and install Playwright's chromium browser.

#### Scenario: clean runner checkout
- **WHEN** CI runs on a fresh GitHub-hosted runner
- **THEN** `npm ci` SHALL succeed without cloning or downloading bundled resources
- **AND** `web/dist` SHALL be built by an explicit workflow step before E2E starts

### Requirement: Type errors block the build
The `web/` package SHALL provide a `typecheck` script running `tsc --noEmit`, and CI SHALL run it as a gate independent of `vite build` (which does not typecheck). The typecheck gate SHALL pass on `main` (including `web/src/components/Composer.tsx`).

#### Scenario: type error introduced in a PR
- **WHEN** a pull request contains TypeScript that fails `tsc --noEmit`
- **THEN** the CI typecheck step SHALL fail the workflow

### Requirement: Lint gate
The project SHALL include a configured linter (Biome) with correctness rules enabled for root JavaScript and `web/` TypeScript/TSX, runnable via a single `npm run lint` script, green on `main`.

#### Scenario: lint detects a correctness issue
- **WHEN** a pull request introduces code that trips a Biome correctness rule
- **THEN** the CI lint step SHALL fail the workflow

### Requirement: Unit tests are machine-independent

All unit tests SHALL resolve dependencies through repo-relative paths, with no absolute paths tied to a
specific developer machine. `npm run test:unit` SHALL pass on a clean checkout on any machine.

The unit suite SHALL be enumerated as the **union of every directory that holds unit tests**, not as a
single glob: `scripts/test-*.mjs`, `lib/*.test.js`, `test/*.test.mjs`, and `agent-runner/test/*.test.mjs`.
`npm run test:unit` and the CI shards SHALL both derive from that one enumeration, so the local suite and
the sharded lane can never drift apart. A test file added to a listed directory SHALL join the suite
without anyone editing a list.

A test file that cannot run under `node --test` SHALL declare it in its first lines
(`// lane-skip: <reason>`), and every skip SHALL be named in the lane's output. A `*.test.*` file under
the repository that is in neither the enumeration nor a directory owned by another lane is a **defect**:
existing without running is how two files sat broken and unnoticed (one had never executed at all).

#### Scenario: fresh clone

- **WHEN** a developer clones the repository to an arbitrary path and runs `npm run test:unit`
- **THEN** all unit tests SHALL pass without module-not-found errors

#### Scenario: 新增一个测试文件自动进车道

- **WHEN** a new `*.test.*` file is added under a listed directory (`scripts/`, `lib/`, `test/`,
  `agent-runner/test/`)
- **THEN** the suite enumeration SHALL include it with no list edit
- **AND** the shard split SHALL still be an exact partition (no duplicate, no omission)

#### Scenario: 车道外的测试文件是缺陷

- **WHEN** a `*.test.*` file exists outside the enumeration and outside a directory owned by another lane
- **THEN** the coverage gate SHALL fail and name the file
- **AND** it MUST NOT pass by treating "fewer tests ran" as success

#### Scenario: 不能在本车道跑的测试必须自己声明

- **WHEN** a test file in a listed directory cannot run under `node --test` in this lane
- **THEN** it SHALL carry a `// lane-skip: <reason>` marker
- **AND** the lane SHALL print the skipped file with no default silence

### Requirement: 非 web 客户端纳入 ubuntu 经济门

CI SHALL cover the non-web clients with offline gates that run exclusively on `ubuntu-*` runners: for the
Expo mobile app (`app/`), lint → typecheck (`tsc --noEmit`) → unit tests; for the WeChat mini-program
(`miniapp/`), typecheck → **its whole `test:unit` set**. The miniapp suite SHALL be enumerated by directory
glob rather than a hand-maintained list of paths, so a new test file joins without an edit. These gates
SHALL trigger when the client or the shared core changes (`app/**`, `miniapp/**`, `packages/core/**`, or the
workflow files themselves), and a failure in any of them SHALL fail the overall CI status.

#### Scenario: 共享 core 变更触发双端门禁

- **WHEN** a pull request or push to `main` touches `packages/core/**`
- **THEN** the mobile app gates (lint/typecheck/unit) and the miniapp gates (typecheck/unit) SHALL run and
  report a combined failing status if any client gate fails

#### Scenario: 移动 app 类型错误被拦截

- **WHEN** a change introduces a TypeScript error under `app/`
- **THEN** the CI app typecheck step SHALL fail the workflow before any APK or emulator leg starts

#### Scenario: miniapp 类型错误被拦截

- **WHEN** a change introduces a TypeScript error under `miniapp/`
- **THEN** the CI miniapp typecheck step SHALL fail the workflow

#### Scenario: miniapp 新增测试文件自动进 CI

- **WHEN** a new `*.test.mjs` file is added under `miniapp/src/`
- **THEN** the miniapp CI unit step SHALL run it with no list edit
- **AND** the step MUST NOT remain limited to a single hand-picked test file

### Requirement: 重腿走公开池快照通道，私有仓仅 ubuntu

Every workflow job that runs against this private repository's GitHub Actions quota SHALL use an `ubuntu-*` runner. Desktop release matrix legs (macOS ×2, Windows ×1), the Windows install smoke, and the mobile Maestro iOS/Android legs SHALL execute through the public build-pool snapshot channel: a cleaned snapshot that passes a zero-leak check (gitleaks) pushed to a side branch of the public pool repository, triggered by tag or dispatch there. The snapshot process SHALL follow a checked-in manifest that fixes which workflows are retained and which checks run before the push.

#### Scenario: 桌面版本出包
- **WHEN** a desktop release is prepared
- **THEN** its macOS/Windows build matrix SHALL run on the public pool side-branch channel, and the run URL plus artifact checksums SHALL be recorded in the maintenance log before the download page is updated

#### Scenario: 私有仓 workflow 评审
- **WHEN** a workflow file in this repository is added or modified
- **THEN** no job SHALL declare a non-ubuntu `runs-on` unless the change is accompanied by a maintenance-log entry recording the estimated monthly billed minutes and a reviewer sign-off

#### Scenario: 私有额度耗尽时重腿不断供
- **WHEN** the private monthly Actions quota is exhausted
- **THEN** desktop/mobile heavy legs SHALL still be runnable via the pool channel without waiting for the monthly reset

### Requirement: 定时档预算护栏

The private repository SHALL NOT host any scheduled (cron) CI leg on macOS or Windows runners, and any scheduled ubuntu leg SHALL have its estimated billed minutes recorded in the maintenance log. The mobile end-to-end nightly iOS leg SHALL be removed from the private schedule; equivalent coverage SHALL be provided as a manual dispatch or a pool-side schedule.

#### Scenario: 新增定时档过闸
- **WHEN** a new cron-triggered leg is proposed for a private-repo workflow
- **THEN** it SHALL be ubuntu-only and its estimated monthly billed minutes SHALL be logged before merge

#### Scenario: iOS 覆盖仍可获取
- **WHEN** a maintainer needs an iOS simulator end-to-end run
- **THEN** it SHALL be startable on demand (manual dispatch or pool-side schedule) rather than running nightly against private quota

### Requirement: 桌面装机验收轨随发布自动执行

桌面 release 工作流 SHALL 在安装包构建完成后自动执行装机验收作业（解析包体、安装、启动内置管家并断言 UI 附着、退出 UI 后断言后端存活、卸载后断言清场），并在任一断言失败时把整次发布置为失败。该作业的默认腿运行在 Windows；macOS 腿为可选（显式请求时执行）。

#### Scenario: tag 发布自动验收
- **WHEN** 桌面 release 由 tag 触发且安装包构建成功
- **THEN** 装机验收作业 SHALL 自动运行，并断言「UI 附着管家 / 退 UI 后端存活 / 卸载清场」三段行为

#### Scenario: 断言失败阻塞发布
- **WHEN** 装机验收的任一断言失败
- **THEN** 工作流整体结论 SHALL 为失败，失败证据（日志/状态输出）随运行保留

#### Scenario: macOS 腿按需执行
- **WHEN** 需要 macOS 侧装机验收
- **THEN** 它 SHALL 能通过显式请求同一工作流运行，且默认为不执行以控制成本

### Requirement: 移动端验收轨可排程

移动端端到端验收（配对、页签、语言切换、聊天错误面、图表四系列）SHALL 具备定时 + 手动的双通道运行形态，且其「是否自动执行」的结论 SHALL 与这些腿实际运行的计费面一致：当它们运行在公开仓（Actions 免费、公开仓 macOS runner 免费）上时，MUST NOT 因「私仓额度出血」的理由被永久钉为手动。图表流 SHALL 断言四类系列均渲染成功且未回落。定时档在所需凭据或环境缺失时 SHALL 显式报告跳过（而非静默成功）。手动 dispatch 的按需能力 SHALL 保留。

#### Scenario: 定时验收自动执行
- **WHEN** 排程触发且所需凭据存在
- **THEN** 移动端完整验收 SHALL 在公开仓运行，并以运行结论反映通过/失败

#### Scenario: 图表四系列断言
- **WHEN** 图表验收流依次请求柱状/折线/饼图/散点
- **THEN** 每次 SHALL 断言渲染成功状态出现且回落状态不出现

#### Scenario: 凭据缺失显式跳过
- **WHEN** 排程所需凭据未配置
- **THEN** 运行 SHALL 明确标注为跳过（输出可见），且不产生"验收已通过"的信号

#### Scenario: 手动按需仍可用
- **WHEN** 维护者需要立即跑一次移动端完整验收
- **THEN** 该验收轨 SHALL 仍可通过手动 dispatch 触发，而不必等待定时档

### Requirement: e2e 快车道按文件分片并行，预算闸判整体

The fast e2e lane (the offline `fast` Playwright project — 137 spec files / 749 tests,
measured 2026-11-15 by `--project=fast --list`; 28.9 min as one serial step) SHALL run on
CI as a **file-list shard matrix** (Playwright `--shard=i/N`,
which partitions the file list when `fullyParallel: false` — never a per-case split), each
shard on its own runner with its own throwaway server and temp store dirs, so the
within-file ordering invariant survives and the wall clock drops ~N×. Shards SHALL run
with `fail-fast: false`.

The flake-budget gate SHALL judge the **whole lane, never a single shard**: every shard
writes its own Playwright JSON report, and the budget step aggregates ALL shard reports
(observed files, failed specs, per-shard red attribution). Two completeness conditions are
part of the verdict, not advisory:

1. **每一份分片报告都必须到达。** A shard that produced no report means the lane never
   ran to completion (server boot failure, artifact storage quota) — the gate SHALL fail
   naming the missing shard index. Silence is not a pass: "eight green shards plus a full
   disk" is not a fact about the code.
2. **分片并集必须等于车道自己的枚举。** The budget step SHALL enumerate the lane
   independently (`npx playwright test --project=fast --list`) and compare the union of
   spec files observed across shard reports against it in BOTH directions: a lane file no
   shard observed, or a file the shards ran that the enumeration does not know, is a
   named failure. If the enumeration itself cannot be produced, the verdict is
   **undetermined** and the step SHALL fail naming that fact — an incomplete gate must
   never read as green.

The step SHALL print, on every run (green included): how many shard reports were read,
the aggregated passed/red counts, and the known-flaky ledger with per-file clean/red state
aggregated across shards.

#### Scenario: 四片并行缩短墙钟

- **WHEN** a push triggers CI on the fast e2e lane
- **THEN** the lane SHALL be split across N runners by file list, each holding the
  within-file ordering invariant
- **AND** the round's e2e wall clock SHALL be bounded by the slowest shard plus one
  shard's preparation, not by the serial lane time

#### Scenario: 分片报告缺失被点名

- **WHEN** one shard's JSON report never reaches the budget step (shard died before the
  reporter ran, or the artifact upload failed on storage quota)
- **THEN** the budget step SHALL fail naming that shard index with the likely cause
- **AND** it MUST NOT pass by aggregating only the reports that arrived

#### Scenario: 分片并集与车道枚举双向一致

- **WHEN** the union of spec files observed across shard reports differs from the lane's
  own `--list` enumeration in either direction
- **THEN** the budget step SHALL fail naming the files on the short side and the long side
- **AND** a file dropped by a shard split SHALL NOT be absorbed silently into a green run

#### Scenario: 聚合后的红与账本

- **WHEN** shards finish with reds that are inside the flake budget and all on the
  known-flaky list
- **THEN** the aggregated gate SHALL pass and print the ledger with each listed file's
  clean/red state across ALL shards (a file red on shard 2 and clean on shard 3 counts red)
- **AND** a regression in a file outside the list SHALL fail the gate exactly as it does
  in the single-report form

### Requirement: 跨分片重复的独立依赖树至多完整安装一次

对每个独立锁文件的依赖树（`~/.dsh-matrix`、`facet/cli`、`app`），CI SHALL 在依赖未变时跨分片/跨 run 复用已安装产物，使同一份完整安装在一个 run 内至多发生一次。根与 `web/` 依赖 SHALL 依赖 `setup-node` 的 npm 下载缓存，不对其 `node_modules` 做跨 job 复用（公开快照的符号链接风险）。

#### Scenario: 分片复用安装产物

- **WHEN** 一个 run 启动 8 个 unit 分片与 4 个 e2e 分片
- **THEN** 每个独立依赖树在锁文件未变时由缓存提供，完整安装至多执行一次
- **AND** 缓存以对应锁文件哈希 + OS + Node 版本为键，锁文件变化即重建

#### Scenario: 缓存未命中

- **WHEN** 安装产物缓存未命中（锁文件变化或首跑）
- **THEN** 该 job 就地执行与原流程一致的安装，且 run 结果不得因此被误报为代码失败

### Requirement: 红门不得以跳过换绿

CI 判定为绿 SHALL 只源于判据本身通过；`continue-on-error`、`if: false`、删除测试、放宽断言都不得作为回绿手段。

#### Scenario: 绿来自判据通过

- **WHEN** push 到 `main` 的 CI 显示为绿
- **THEN** 所有门（lint、单测、e2e、flake 预算、coverage 完整性）均已实际执行并通过

#### Scenario: 笼统的红被消除

- **WHEN** CI 为红
- **THEN** 红点可定位到具体 job 与具体测试/文件，而非一个覆盖全链路的状态

### Requirement: 克隆深度匹配测试需求

CI checkout 的 `fetch-depth` SHALL 只在确证有测试依赖仓库历史时取全历史，其余 job SHALL 使用满足其测试的最小深度。

#### Scenario: 无历史依赖的 job 用浅克隆

- **WHEN** 一个 job 的测试经复跑确认不读取历史提交
- **THEN** 该 job 使用默认浅克隆

#### Scenario: 有历史依赖的测试不被打红

- **WHEN** 某测试确实读取仓库历史（如查找引入某改动的提交）
- **THEN** 关闭其历史依赖或对其所在 job 保留全历史，二者择一并写明理由，不得使该测试因克隆深度而失败

### Requirement: 单 run 的 job 数与并发占用受控

CI SHALL 将单次 push 的 job 数与账号级并发槽占用控制在不会让并行会话的 run 互相长时间排队为目标的预算内，并在设计文档中记录该预算。

#### Scenario: 并行会话不互相堵死

- **WHEN** 多个会话在短时间内各自向 `main` 推送并触发 CI
- **THEN** 这些 run 能在合理时间内推进，而非因单 run 占满并发槽而长时间 `queued`

### Requirement: 移动重腿的自动执行形态与计费面一致

移动端重腿（Maestro Android 模拟器、iOS 模拟器构建）SHALL 在其实际运行的计费面允许时自动执行：落在公开仓（Actions 足够免费）上的重腿 MUST NOT 因「私仓额度」理由被永久钉为手动，SHALL 至少有一条定时触发；若某腿确实会消耗私有配额，则 MUST 走既有公开池快照通道而非直接消耗。

#### Scenario: 公开仓重腿不永久手动
- **WHEN** 某移动端重腿的执行定义落在公开仓（Actions 免费）
- **THEN** 该腿 SHALL 有定时触发，而不只是 manual dispatch

#### Scenario: 私仓配额面走池通道
- **WHEN** 某移动端重腿的执行定义会消耗私有 Actions 配额
- **THEN** 它 SHALL 通过公开池快照通道执行，而不是在主仓直接跑

### Requirement: 定时触发的重腿在环境缺失时显式跳过

定时触发的移动重腿 SHALL 在其运行前提（模拟器/凭据/工具链）缺失时显式标注跳过（可见结论），MUST NOT 静默变绿，也 MUST NOT 因跳过而产生「验收已通过」的信号。

#### Scenario: 定时档缺模拟器跳过
- **WHEN** 定时触发但所需模拟器/环境不可用
- **THEN** 该次运行 SHALL 明确标注为跳过并说明原因，不标记为通过

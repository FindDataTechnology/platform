# 前端 CI 证据索引（frontend-ci-evidence/1）

本目录把公开仓 `FindDataTechnology/platform` 的真实 GitHub Actions 产出**随仓留档**：
每个文件都是 CI 在真实模拟器 / 真视口上生成的原始 JSON、Markdown 报告或从产物原样复制的索引，
并带 `sourceCommit`、运行号、artifact 校验和与可复跑的 `gh` 命令。

- 对应契约：`product-blueprints/frontend-solution.yaml` → `us-frontend-ci-evidence` A1
- 机器可读总清单：`manifest.json`（schema `frontend-ci-evidence/1`）
- 公共仓库：`FindDataTechnology/platform`
- 证据源公开快照提交：`dbf5e8776e1389a59e42cc08e37cd2a0085af445`（其提交信息声明 `snapshot: paas gitee/main 43f355491b4b2d397d72ace4ed551803f3e91433`）
- 采集时 gitee 主干：`7d3436e56d7ec90300740784ec29170ea81ebe43`（本目录是其后仅新增证据文档的提交）

## 两条流水线与结果

| 证据套件 | GitHub run | 公开快照 sourceCommit | 对应 gitee 源提交 | 结论 |
|---|---|---|---|---|
| mobile-gates（三端对账 + 视口门浅色 + 深色双跑） | [53088469461](https://github.com/FindDataTechnology/platform/actions/runs/53088469461)（#23） | `dbf5e8776e1389a59e42cc08e37cd2a0085af445` | `43f355491b4b2d397d72ace4ed551803f3e91433` | **success · verdict=pass** |
| app-e2e（iOS 模拟器 + Android 模拟器录屏与截图） | [53088469470](https://github.com/FindDataTechnology/platform/actions/runs/53088469470)（#286） | `dbf5e8776e1389a59e42cc08e37cd2a0085af445` | `43f355491b4b2d397d72ace4ed551803f3e91433` | **success（gates / apk / Android / iOS 均 success；KVM preflight 按设计 skipped）** |

两次运行都是公开快照主干的 `push` 触发，非手工伪造；`gitee 源提交` 来自公开快照提交里的 `snapshot: paas gitee/main <sha>`。

证据与采集时 gitee main `7d3436e56d` 的对应关系：`git diff --name-only 43f355491..7d3436e56` 只有 7 个路径：
`e2e/zhiyu-unread-badge.spec.js`、`facet/cli/sprint-commands.mjs`、`facet/cli/workstream-commands.mjs`、
`scripts/tide-sprint-supervisor.mjs`、`test/facet-sprint.test.mjs`、`test/tide-sprint-supervisor.test.mjs`、
`test/tide-workstreams.test.mjs`。它们都不是 mobile-gates 的触发路径（`web/**`、`packages/core/**`、`scripts/mobile-*`、
`scripts/serve-spa-static.mjs`、`test/mobile-*.test.mjs`、`product-blueprints/mobile-clients.yaml`、
`.github/workflows/mobile-gates.yml`），也不是 app-e2e 的触发路径（`app/**`、`packages/core/**`、
`.github/workflows/app-e2e.yml`；注意 `e2e/**` 不在该 workflow 的 push paths 内）。所以这两套证据仍然对应当前主干的真实前端代码。

## mobile-gates：对账门 + 11/11 路由 × 深浅双跑

文件目录：`mobile-gates-53088469461/`

- `ci-lane.json`：聚合判词，`schema=mobile-viewport-ci-lane/1`，`sourceCommit=dbf5e87…`，`routes` 11 条，`light.verdict=pass`、`dark.verdict=pass`、总 `verdict=pass`。
- `viewport-audit-light.json` / `viewport-audit-dark.json`：两次真视口跑（iPhone 13 390×844 DPR3 touch zh-CN）的完整逐页指标与截图文件名。
- `viewport-audit-light.md` / `viewport-audit-dark.md`：CI 生成的 Markdown 报告（带复跑命令）。
- `parity-report.md` / `parity-report.json` / `parity-candidates.json`：同一 run 的三端对账门原始输出。
- `artifact-files.json`：artifact 内 27 个文件的路径 / 字节数 / SHA-256（包括 22 张 PNG 截图），并记录 artifact 名称与根路径。

核心统计（浅色与深色各自都是）：

| 指标 | 浅色 | 深色 |
|---|---|---|
| 路由通过 / 失败 | 11 / 0 | 11 / 0 |
| 横向溢出页 / 最坏溢出 | 0 / 0px | 0 / 0px |
| 过小控件页 / 过小控件数 | 0 / 0（共 500 个独立控件） | 0 / 0（共 500 个独立控件） |
| LCP 超预算页 | 0 | 0 |
| 初始 JS 超预算页 | 0 | 0 |
| 棘轮超限页 | 0 | 0 |
| 控制台报错页 / 豁免后违规页 | 11 / 0 | 11 / 0 |
| 仍在加载页 / 报错页面态页 / 豁免页面态页 / 未接页面态契约页 | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |

路由清单：`/`、`/login`、`/chat`、`/inbox`、`/settings`、`/fleet`、`/projects`、`/machines`、`/abilities`、`/domains`、`/tide`。
**11/11 路由页面态均为 `ready`，`pageStateExempted=false`；无任何页面态豁免**（`errorStateExemptedPages=0`）。
`/abilities` 由本仓 `server.js` 代理到独立 FACET 服务（SQLite 夹具）返回 `ability-catalog/2`，不再落错误态。

如实说明：
- `consoleAllowlist.entries=[]`、`consoleAllowlist.used=[]`，没有使用任何 console allowlist 豁免；
- `consoleErrorPages=11` / `consoleExemptedPages=11` 来自视口门自己对页面外链脚本 `https://wanxing.finddatatech.cloud/copilot.js`
  的自动拦截（`echoExempted.echo-of-blocked-external=11`，`blockedExternalRequests` 记录该 URL），属于门自身的第三方脚本隔离，
  不是 allowlist 豁免，也不是页面自身报错；`consoleViolationPages=0`。

三端对账门（`parity-report.json`）：`verdict=pass`，web 页面路由 48 条全部已分类（`classified=48`、`unclassified=0`；
另有 21 条 redirect 路由）；状态分布「已有 32 · 计划中 43 · 明确不做 21」；老化「计划中」超 14 天阈值 0 条，
`parity-candidates.json` 生成候选 0 条（`count=0`，机制无红）。

Artifact：
- `mobile-viewport-evidence-ci-dbf5e8776e1389a59e42cc08e37cd2a0085af445`：id `18381126816`，大小 `3,722,466` bytes，digest `sha256:c0a5dc8c3f8a51bbc14e20ce4a3a8ab0f3cfac39dc3717c0ea4087fdc494fb93`，保留至 `2027-01-31T04:30:08Z`
- `mobile-gate-evidence`（对账报告原包）：id `18381292313`，大小 `12,864` bytes，digest `sha256:ae58742526b6cd4d32543faeb576f1af4f0672e10634fa6f6f4e777890bfa358`，保留至 `2027-01-15T04:30:07Z`

复跑 / 取回：

```bash
# 取回已产出的深浅双跑原始证据（含 22 张截图）
gh run download 53088469461 --repo FindDataTechnology/platform \
  -n mobile-viewport-evidence-ci-dbf5e8776e1389a59e42cc08e37cd2a0085af445 -D /tmp/ev-mg
gh run download 53088469461 --repo FindDataTechnology/platform -n mobile-gate-evidence -D /tmp/ev-parity

# 重新触发整条 mobile-gates（含 parity gate、web 构建、api-backed 浅色/深色视口两跑）
gh workflow run mobile-gates.yml --repo FindDataTechnology/platform --ref main
```

## app-e2e：iOS / Android 模拟器截图与录屏

文件目录：`app-e2e-53088469470/`
- `android/index.json`、`ios/index.json`：CI 的 `e2e/mobile-evidence-index.mjs` 原样生成的索引（`schema=mobile-e2e-evidence-index/1`），每条 checkpoint/recording 带 `path`、`bytes`、`sha256`、`sourceCommit`、`scheme`、`language`、`capability`。
- `android/store-listing.md`、`ios/store-listing.md`：同一 CI 生成的上架材料索引（App Store 审核截图、录屏清单与如实 limitations）。

两份索引的共同结果（`sourceCommit=dbf5e8776e1389a59e42cc08e37cd2a0085af445`，`runId=53088469470`）：

| 平台 | flows | checkpoints / 截图 | recordings | 索引校验 | 截图配色 | 语言 |
|---|---|---|---|---|---|---|
| Android 模拟器（job `android`） | 8 | 29 / 29 PNG | 8 MP4 | `validationErrors=[] · ok=true · recordingsOk=true` | light | zh / en |
| iOS 模拟器（job `ios-nightly`） | 8 | 29 / 29 PNG | 8 MP4 | `validationErrors=[] · ok=true · recordingsOk=true` | light | zh / en |

共同 flows：`capture`、`charts`、`chat-stream`、`language-switch`、`pairing`、`tabs`、`zhiyu`、`zhiyu-attachment`。
能力覆盖：`attachments`、`capture`、`charts`、`chat`、`i18n`、`navigation`、`pairing`、`zhiyu`。

Job 结论：`app lint → typecheck → unit` success；`android APK (release, bundled JS)` success；
`Maestro (android emulator)` success；`Maestro (iOS simulator)` success；`android emulator preflight (KVM)` skipped
（workflow 只在该 job 的 `schedule` 事件执行，push 事件按设计跳过，不是门禁跳过或豁免）。

Artifact：
- Android `android-e2e-evidence`（id `18381194781`，`2,315,669` bytes，`sha256:36f9b697b8ec84543006f18dbe567f586aed43ac6bbc2bd5f375ff6bdf79edec`，保留至 `2027-01-31T04:55:35Z`）
- iOS `ios-e2e-evidence`（id `18383096076`，`83,559,327` bytes，`sha256:3db8ec06aeb149f4e981ba475339a61457820628059a042d62a047ceacee963b`，保留至 `2027-01-31T05:10:19Z`）
- `yizuo-e2e-apk`（id `18380404882`，大小 `36,359,512` bytes，`sha256:d7f2c056308f66823f0a126d8ccfe9aa3e3be87b4e795a9095bc2314a9dcca9d`，保留至 `2027-01-08T04:44:20Z`）

复跑 / 取回：

```bash
# 取回双端真实证据（iOS 解压约 300MB，含 29 张 PNG + 8 段 MP4）
gh run download 53088469470 --repo FindDataTechnology/platform -n android-e2e-evidence -D /tmp/ev-android
gh run download 53088469470 --repo FindDataTechnology/platform -n ios-e2e-evidence -D /tmp/ev-ios

# 重新触发 app-e2e（gates + apk + Android 模拟器 + iOS 模拟器）
gh workflow run app-e2e.yml --repo FindDataTechnology/platform --ref main
```

## 为什么仓库里没有直接提交二进制

`e2e/mobile-evidence-index.mjs` 的 `store-listing.md` 已明确：**索引引用 CI artifact 里真实存在的截图与录屏（路径 + SHA-256），不随 git 仓提交二进制**；iOS 原始产物解压约 300MB，若每次 push 都进 git 会把公开快照撑爆。本目录沿用该口径：
- 随仓：CI 原始 JSON/Markdown、每条截图与录屏的路径/字节数/SHA-256、artifact 名称/id/digest/过期时间、复跑命令；
- 完整二进制：按上面的 `gh run download` 从对应 run 取回，或在 30 天保留期前 `gh workflow run` 重跑复现。

## 证据边界

- mobile-gates 的 11/11 路由在深浅双色下均页面态 `ready`，无页面态豁免，零横向溢出、零过小控件、无 LCP/JS/棘轮超预算、无 console allowlist 豁免后违规；11 次 console 豁免只来自门自动阻断第三方 `copilot.js` 外链，详见上。
- app-e2e 证据为模拟器（iOS Simulator / Android Emulator），不含真机；上架截图尺寸拼图、真机状态与 App Store 实际提审状态见 `ios/store-listing.md` 的 limitations，未伪造。
- `app-e2e` run 53088469470 的 `android emulator preflight (KVM)` job 按 workflow 设计只在 `schedule` 事件执行，push 事件为 skipped，不是门禁跳过或豁免。

# 前端 CI 证据索引（frontend-ci-evidence/1）

本目录把公开仓 `FindDataTechnology/platform` 的真实 GitHub Actions 产出**随仓留档**：
每个文件都是 CI 在真实模拟器 / 真视口上生成的原始 JSON、Markdown 报告或从产物原样复制的索引，
并带 `sourceCommit`、运行号、artifact 校验和与可复跑的 `gh` 命令。

- 对应契约：`product-blueprints/frontend-solution.yaml` → `us-frontend-ci-evidence` A1
- 机器可读总清单：`manifest.json`（schema `frontend-ci-evidence/1`）
- 公共仓库：`FindDataTechnology/platform`
- 采集时 gitee 主干：`297f1cd5231613653e52eee7004068923ea53ece`（当时公开仓 main 为 `9a792d8`，对应其前一 gitee 提交 `c51aa34576`；`297f1cd523` 是其后继续推进的主干）

## 两条流水线与结果

| 证据套件 | GitHub run | 公开快照 sourceCommit | 对应 gitee 源提交 | 结论 |
|---|---|---|---|---|
| mobile-gates（视口门浅色 + 深色双跑） | [53022983445](https://github.com/FindDataTechnology/platform/actions/runs/53022983445)（#22） | `136c7f80807edb3fb23120c2e39359261cafa099` | `a87b274b92` | **success · verdict=pass** |
| app-e2e（iOS 模拟器 + Android 模拟器录屏与截图） | [53058749110](https://github.com/FindDataTechnology/platform/actions/runs/53058749110)（#285） | `a3e479b7c9623369d956e1a53f62520ab1ac843c` | `d2ed0895f1` | **success（Android / iOS 均 success）** |

两次运行都是公开快照主干的 `push` 触发，非手工伪造；`gitee 源提交` 来自公开快照提交里的 `snapshot: paas gitee/main <sha>`。

证据与当前主干的对应关系：`git diff --name-only` 已核对，从各自源提交到采集时的 gitee main `297f1cd523`：
- mobile-gates 关注的 `web/**`、`packages/core/**`、`scripts/mobile-*`、`scripts/serve-spa-static.mjs`、`test/mobile-*.test.mjs`、`.github/workflows/mobile-gates.yml` 无任何变更；
- app-e2e 关注的 `app/**`、`packages/core/**`、`e2e/**`、`.github/workflows/app-e2e.yml` 无任何变更。
所以这两套证据仍然对应当前主干的真实前端代码（最近一次前端相关改动分别就是 `a87b274b92` 和 `d2ed0895f1`）。

## mobile-gates：11/11 路由 × 深浅双跑

文件目录：`mobile-gates-53022983445/`

- `ci-lane.json`：聚合判词，`schema=mobile-viewport-ci-lane/1`，`sourceCommit=136c7f80…`，`routes` 11 条，`light.verdict=pass`、`dark.verdict=pass`、总 `verdict=pass`。
- `viewport-audit-light.json` / `viewport-audit-dark.json`：两次真视口跑（iPhone 13 390×844 DPR3 touch zh-CN）的完整逐页指标与截图文件名。
- `viewport-audit-light.md` / `viewport-audit-dark.md`：CI 生成的 Markdown 报告（带复跑命令）。
- `artifact-files.json`：artifact 内 27 个文件的路径 / 字节数 / SHA-256（包括 22 张 PNG 截图），并记录 artifact 名称与根路径。

核心统计（浅色与深色各自都是）：

| 指标 | 浅色 | 深色 |
|---|---|---|
| 路由通过 / 失败 | 11 / 0 | 11 / 0 |
| 横向溢出页 / 最坏溢出 | 0 / 0px | 0 / 0px |
| 过小控件页 / 过小控件数 | 0 / 0（共 500 个独立控件） | 0 / 0（共 500 个独立控件） |
| LCP 超预算页 | 0 | 0 |
| 初始 JS 超预算页 | 0 | 0 |
| 控制台报错页（豁免后违规） | 11 / 0 | 11 / 0 |
| 仍在加载页 / 未接页面态契约页 | 0 / 0 | 0 / 0 |

路由清单：`/`、`/login`、`/chat`、`/inbox`、`/settings`、`/fleet`、`/projects`、`/machines`、`/abilities`、`/domains`、`/tide`。

如实说明：页面态（`mobile-page-state/1`）10/11 为 `ready`；`/abilities` 在 api-backed lane 里为 `error（豁免）`，命中了视口门已有的 HTTP 4xx 豁免策略，因此门判 PASS、`errorStateExemptedPages=1`。这不是空白/假绿（整页 296 个控件均完成实测、零溢出、零过小），但如果要把「页面态全 ready」收紧到 11/11，需要另立 change 接上 `/api/abilities` 的真实数据。

Artifact：
- 名称：`mobile-viewport-evidence-ci-136c7f80807edb3fb23120c2e39359261cafa099`
- id：`18353985900`，大小 `3,730,436` bytes，digest：`sha256:7028c8ae04bd23a7095ea22414e79f05865da09ec61deee1e0c36e5afa24a887`，保留至 `2027-01-30T19:12:38Z`
- 另有 `mobile-gate-evidence`（id `18352663688`，`sha256:b2c47ab8b575b4ce2f880c528412a1483bf83970b45bdcd3149e951fa7c09a45`）

复跑 / 取回：

```bash
# 取回已产出的深浅双跑原始证据（含 22 张截图）
gh run download 53022983445 --repo FindDataTechnology/platform \
  -n mobile-viewport-evidence-ci-136c7f80807edb3fb23120c2e39359261cafa099 -D /tmp/ev-mg

# 重新触发整条 mobile-gates（含 parity gate、web 构建、api-backed 浅色/深色视口两跑）
gh workflow run mobile-gates.yml --repo FindDataTechnology/platform --ref main

# 本地直接复跑单色（报告里的命令；需先起 server.js 与 serve-spa-static --api 在 :4180）
node scripts/mobile-viewport-gate.mjs --base http://127.0.0.1:4180 \
  --paths /,/login,/chat,/inbox,/settings,/fleet,/projects,/machines,/abilities,/domains,/tide \
  --out evidence/mobile-audit/out --name viewport-audit-light --scheme light
node --test test/mobile-viewport-budget-policy.test.mjs test/mobile-page-state.test.mjs \
  test/mobile-console-verdict.test.mjs test/mobile-dark.test.mjs
```

## app-e2e：iOS / Android 模拟器截图与录屏

文件目录：`app-e2e-53058749110/`
- `android/index.json`、`ios/index.json`：CI 的 `e2e/mobile-evidence-index.mjs` 原样生成的索引（`schema=mobile-e2e-evidence-index/1`），每条 checkpoint/recording 带 `path`、`bytes`、`sha256`、`sourceCommit`、`scheme`、`language`、`capability`。
- `android/store-listing.md`、`ios/store-listing.md`：同一 CI 生成的上架材料索引（App Store 审核截图、录屏清单与如实 limitations）。

两份索引的共同结果（`sourceCommit=a3e479b7c9623369d956e1a53f62520ab1ac843c`，`runId=53058749110`）：

| 平台 | flows | checkpoints / 截图 | recordings | 索引校验 | 截图配色 | 语言 |
|---|---|---|---|---|---|---|
| Android 模拟器（job `android`） | 8 | 29 / 29 PNG | 8 MP4 | `validationErrors=[] · ok=true · recordingsOk=true` | light | zh / en |
| iOS 模拟器（job `ios-nightly`） | 8 | 29 / 29 PNG | 8 MP4 | `validationErrors=[] · ok=true · recordingsOk=true` | light | zh / en |

共同 flows：`capture`、`charts`、`chat-stream`、`language-switch`、`pairing`、`tabs`、`zhiyu`、`zhiyu-attachment`。
能力覆盖：`attachments`、`capture`、`charts`、`chat`、`i18n`、`navigation`、`pairing`、`zhiyu`。

Android artifact 名称 `android-e2e-evidence`（id `18369783592`，`2,305,317` bytes，`sha256:a9313cb9d3c90f0e098ac7779c842fa9ffa17789a6cd567ef914869fb4790eb3`，保留至 `2027-01-31T00:30:26Z`）。
iOS artifact 名称 `ios-e2e-evidence`（id `18370564159`，`74,648,420` bytes，`sha256:a5847e6ec2e173fc512cdefad151ce688d15e6ade5ef71149ebfa461161cb086`，保留至 `2027-01-31T00:47:46Z`）。
另有 `yizuo-e2e-apk`（id `18368752196`，大小 `36,359,519` bytes，`sha256:1c003b9f3186078ee26879fb0963b2ba64638f7317c7945052981605fd24dc45`）。

复跑 / 取回：

```bash
# 取回双端真实证据（iOS 解压约 300MB，含 29 张 PNG + 8 段 MP4）
gh run download 53058749110 --repo FindDataTechnology/platform -n android-e2e-evidence -D /tmp/ev-android
gh run download 53058749110 --repo FindDataTechnology/platform -n ios-e2e-evidence -D /tmp/ev-ios

# 重新触发 app-e2e（gates + apk + Android 模拟器 + iOS 模拟器）
gh workflow run app-e2e.yml --repo FindDataTechnology/platform --ref main
```

## 为什么仓库里没有直接提交二进制

`e2e/mobile-evidence-index.mjs` 的 `store-listing.md` 已明确：**索引引用 CI artifact 里真实存在的截图与录屏（路径 + SHA-256），不随 git 仓提交二进制**；iOS 原始产物解压约 300MB，若每次 push 都进 git 会把公开快照撑爆。本目录沿用该口径：
- 随仓：CI 原始 JSON/Markdown、每条截图与录屏的路径/字节数/SHA-256、artifact 名称/id/digest/过期时间、复跑命令；
- 完整二进制：按上面的 `gh run download` 从对应 run 取回，或在 30 天保留期前 `gh workflow run` 重跑复现。

## 证据边界

- mobile-gates 的 `/abilities` 页面态豁免见上；除此之外 11/11 路由在深浅双色下均零横向溢出、零过小控件、无 LCP/JS 超预算、无豁免后控制台违规。
- app-e2e 证据为模拟器（iOS Simulator / Android Emulator），不含真机；上架截图尺寸拼图、真机状态与 App Store 实际提审状态见 `ios/store-listing.md` 的 limitations，未伪造。
- `app-e2e` run 53058749110 的 `android emulator preflight (KVM)` job 按 workflow 设计只在 `schedule` 事件执行，push 事件为 skipped，不是门禁跳过或豁免。

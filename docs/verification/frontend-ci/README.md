# 前端 CI 证据索引（frontend-ci-evidence/1）

> 自动生成，勿手改。由 `.github/workflows/frontend-evidence.yml` 在 GitHub Actions 中运行 `scripts/frontend-ci-evidence.mjs`，从真实 GitHub Actions artifacts 校验并生成；随后 `scripts/frontend-ci-evidence-ingest.mjs` 将它回写到仓库、蓝图证据 sidecar 与看板证据根。

## 本次证据

- 生成时间：`2027-01-01T07:32:09Z`
- 对应公开快照提交：`6151d418c142afa0e2e3c970445cdc200593d698`
- 契约：`product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence` → story `us-frontend-ci-evidence` / 场景 `A1`（criteriaHash `1eec3fe636315afd`）
- 证据判定：**pass**
- 汇总工作流运行：https://github.com/FindDataTechnology/platform/actions/runs/53107316598

- `mobile-gates`：run [53107074868](https://github.com/FindDataTechnology/platform/actions/runs/53107074868)（#24，success，head `6151d418c142afa0e2e3c970445cdc200593d698`，event workflow_dispatch）
- `app-e2e`：run [53088469470](https://github.com/FindDataTechnology/platform/actions/runs/53088469470)（#286，success，head `dbf5e8776e1389a59e42cc08e37cd2a0085af445`，event push）

### 证据为何对当前快照有效

`evidenceValidity` 记录了两条 lane 各自的触发路径与 `git diff --name-only <laneHead>..<sourceMainCommit>` 的实际变更文件：复用旧 run 时，只有变更完全不命中该 lane 的触发路径才接受，否则生成直接 fail-closed（`LANE_STALE`）。

- mobile-gates：fresh（laneHead == sourceMainCommit）
- app-e2e：reused（无触发路径变更；比对 52 个文件）
- 自证据 commit 以来的全部变更路径：`.github/workflows/frontend-evidence.yml`、`BUILD-INFO.json`、`agent-runner/harness/acp.js`、`docs/tide/frontend-ci-evidence.md`、`docs/tide/modes/orchestration-solution.md`、`docs/verification/README.md`、`docs/verification/frontend-ci/README.md`、`docs/verification/frontend-ci/app-e2e-53058749110/android/index.json`、`docs/verification/frontend-ci/app-e2e-53058749110/ios/index.json`、`docs/verification/frontend-ci/app-e2e-53088469470/android/index.json`、`docs/verification/frontend-ci/app-e2e-53088469470/android/store-listing.md`、`docs/verification/frontend-ci/app-e2e-53088469470/ios/index.json`、`docs/verification/frontend-ci/app-e2e-53088469470/ios/store-listing.md`、`docs/verification/frontend-ci/manifest.json`、`docs/verification/frontend-ci/mobile-gates-53088469461/artifact-files.json`、`docs/verification/frontend-ci/mobile-gates-53088469461/ci-lane.json`、`docs/verification/frontend-ci/mobile-gates-53088469461/parity-candidates.json`、`docs/verification/frontend-ci/mobile-gates-53088469461/parity-report.json`、`docs/verification/frontend-ci/mobile-gates-53088469461/parity-report.md`、`docs/verification/frontend-ci/mobile-gates-53088469461/viewport-audit-dark.json`、`docs/verification/frontend-ci/mobile-gates-53088469461/viewport-audit-dark.md`、`docs/verification/frontend-ci/mobile-gates-53088469461/viewport-audit-light.json`、`docs/verification/frontend-ci/mobile-gates-53088469461/viewport-audit-light.md`、`e2e/zhiyu-unread-badge.spec.js`、`facet/cli/acp-reliability.test.mjs`、`facet/cli/sprint-commands.mjs`、`facet/cli/workstream-commands.mjs`、`lib/development-modes.js`、`lib/domain-pattern-gap-scanner.js`、`lib/domain-pattern-gap-scanner.test.mjs`、`lib/facet-sprint.js`、`lib/frontend-ci-evidence-ingest.js`、`lib/frontend-ci-evidence.js`、`lib/goal-loop.js`、`lib/tide-workflow-state.js`、`modes/orchestration-solution/materials/orchestration-solution-playbook.md`、`modes/orchestration-solution/mode.json`、`scripts/frontend-ci-evidence-ingest.mjs`、`scripts/frontend-ci-evidence.mjs`、`scripts/install-frontend-ci-evidence-ingest-launchd.sh`、`scripts/tide-run-backlog.mjs`、`scripts/tide-sprint-supervisor.mjs`、`test/acp-global-index-resume.test.mjs`、`test/acp-resume-mcp.test.mjs`、`test/acp-session-continuity.test.mjs`、`test/facet-sprint.test.mjs`、`test/frontend-ci-evidence.test.mjs`、`test/tide-run-backlog-quota-nonzero.test.mjs`、`test/tide-sprint-supervisor.test.mjs`、`test/tide-workflow-governance.test.mjs`、`test/tide-workstreams.test.mjs`、`verification/verification.yaml`

## 1. 三端路由对账门（mobile-gates）

- verdict：**pass**
- 分类：48/48 个 web 页面路由；未分类 0；计划中老化 0；候选 0
- 状态分布：已有 32 / 计划中 43 / 明确不做 21

## 2. 真视口门 —— 11 条手机路由 × 浅色/深色

- light: 11/11 页通过，横向溢出页=0（最坏 0px），过小控件页=0（0 个），页面态未 ready=0，控制台违规页=0
- dark: 11/11 页通过，横向溢出页=0（最坏 0px），过小控件页=0（0 个），页面态未 ready=0，控制台违规页=0
- 控制台豁免白名单：entries=[]，used=[]；consoleExemptedPages=11/11 仅来自门主动阻断并回显的外链请求 ["https://wanxing.finddatatech.cloud/copilot.js"]（rule=echo-of-blocked-external），不是白名单豁免。

| 路由 | 浅色（结果 / 溢出 / 过小控件 / 页面态） | 深色（结果 / 溢出 / 过小控件 / 页面态） |
| --- | --- | --- |
| `/` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/login` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/chat` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/inbox` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/settings` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/fleet` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/projects` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/machines` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/abilities` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/domains` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/tide` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |

逐路由的完整 json/md 与 22 张截图在 mobile-gates artifacts 中；索引副本在本目录的 `mobile-gates-53107074868/`。

## 3. 模拟器证据（app-e2e）

| 平台 | flows | 检查点截图 | 录屏 | 文件数 | 校验 | artifact |
| --- | --- | --- | --- | --- | --- | --- |
| android | 8 | 29 | 8 | 69 | validationErrors=[] / ok=true / recordingsOk=true | `android-e2e-evidence` (2.2 MB) |
| ios | 8 | 29 | 8 | 85 | validationErrors=[] / ok=true / recordingsOk=true | `ios-e2e-evidence` (79.7 MB) |

- Android 能力覆盖：attachments、capture、charts、chat、i18n、navigation、pairing、zhiyu
- iOS 能力覆盖：attachments、capture、charts、chat、i18n、navigation、pairing、zhiyu
- 两端索引与商店上架材料副本：`app-e2e-53088469470/android/`、`app-e2e-53088469470/ios/`

## 4. 原始 artifacts 与复跑

| lane | artifact | id | 大小 | digest | 保留至 |
| --- | --- | --- | --- | --- | --- |
| mobile-gates | `mobile-viewport-evidence-ci-6151d418c142afa0e2e3c970445cdc200593d698` | 18388847331 | 3.5 MB | `sha256:8e6ad4ddb13bec7cfe8cbe0524513b350aee7cd85ba85f6605a5b9460615c784` | 2027-01-31T07:31:32Z |
| mobile-gates | `mobile-gate-evidence` | 18389145499 | 12.6 KB | `sha256:ea24610307c3e8ac44623e3702fe53e1fdb05a6464d973234cef34ddb30faacc` | 2027-01-15T07:31:31Z |
| app-e2e | `android-e2e-evidence` | 18381194781 | 2.2 MB | `sha256:36f9b697b8ec84543006f18dbe567f586aed43ac6bbc2bd5f375ff6bdf79edec` | 2027-01-31T04:55:35Z |
| app-e2e | `ios-e2e-evidence` | 18383096076 | 79.7 MB | `sha256:3db8ec06aeb149f4e981ba475339a61457820628059a042d62a047ceacee963b` | 2027-01-31T05:10:19Z |

```bash
# 下载原始产物（GitHub CLI）
gh run download 53107074868 -R FindDataTechnology/platform -n mobile-viewport-evidence-ci-6151d418c142afa0e2e3c970445cdc200593d698 -D /tmp/ev-mobile
gh run download 53107074868 -R FindDataTechnology/platform -n mobile-gate-evidence -D /tmp/ev-parity
gh run download 53088469470 -R FindDataTechnology/platform -n android-e2e-evidence -D /tmp/ev-android
gh run download 53088469470 -R FindDataTechnology/platform -n ios-e2e-evidence -D /tmp/ev-ios
# 重新生成/刷新证据包（CI 同款入口）
gh workflow run frontend-evidence.yml -R FindDataTechnology/platform --ref main
```

> 注：iOS 原始证据解压约 300MB；仓库只提交从 artifact 原样提取的 json/md 清单，不提交截图/录屏二进制。逐文件 sha256/bytes 在 manifest 与各 index.json 中。

## 5. 与 verify / 看板 / 教程的关联

- manifest.verification 指向 `product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence` 的 `us-frontend-ci-evidence.A1`，带 `criteriaHash=1eec3fe636315afd`；Tide 侧 ingest 会把它写入 `product-blueprints/frontend-solution.evidence.json`。
- 同一份证据还会打包成 `verify-evidence-bundle-frontend-ci-evidence`（verify-evidence-bundle/1，含 22 张视口截图 + 两端 58 张检查点截图 + 16 段录屏），由 Tide 侧导入证据根后进入看板客户证据页。
- 面向客户的逐步讲解见 `tutorial.md`；机器可读的客户投影见 `customer-view.json`。


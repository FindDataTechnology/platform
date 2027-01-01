# 前端 CI 证据索引（frontend-ci-evidence/1）

> 自动生成，勿手改。由 `.github/workflows/frontend-evidence.yml` 在 GitHub Actions 中运行 `scripts/frontend-ci-evidence.mjs`，从真实 GitHub Actions artifacts 校验并生成；随后 `scripts/frontend-ci-evidence-ingest.mjs` 将它回写到仓库、蓝图证据 sidecar 与看板证据根。

## 本次证据

- 生成时间：`2027-01-01T08:23:21Z`
- 对应公开快照提交：`30f50d31dfae9b511e1bb9dcc439bdd88a3a6db9`
- 契约：`product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence` → story `us-frontend-ci-evidence` / 场景 `A1`（criteriaHash `1eec3fe636315afd`）
- 证据判定：**pass**
- 汇总工作流运行：https://github.com/FindDataTechnology/platform/actions/runs/53112574981

- `mobile-gates`：run [53107074868](https://github.com/FindDataTechnology/platform/actions/runs/53107074868)（#24，success，head `6151d418c142afa0e2e3c970445cdc200593d698`，event workflow_dispatch）
- `app-e2e`：run [53107078607](https://github.com/FindDataTechnology/platform/actions/runs/53107078607)（#287，success，head `6151d418c142afa0e2e3c970445cdc200593d698`，event workflow_dispatch）

### 证据为何对当前快照有效

`evidenceValidity` 记录了两条 lane 各自的触发路径与 `git diff --name-only <laneHead>..<sourceMainCommit>` 的实际变更文件：复用旧 run 时，只有变更完全不命中该 lane 的触发路径才接受，否则生成直接 fail-closed（`LANE_STALE`）。

- mobile-gates：reused（无触发路径变更；比对 27 个文件）
- app-e2e：reused（无触发路径变更；比对 27 个文件）
- 自证据 commit 以来的全部变更路径：`BUILD-INFO.json`、`docs/tide/frontend-ci-evidence.md`、`docs/verification/frontend-ci/README.md`、`docs/verification/frontend-ci/customer-view.json`、`docs/verification/frontend-ci/manifest.json`、`docs/verification/frontend-ci/mobile-gates-53088469461/artifact-files.json`、`docs/verification/frontend-ci/tutorial.md`、`lib/frontend-ci-evidence-ingest.js`、`lib/frontend-ci-evidence.js`、`lib/tide-pg.js`、`lib/tide-verification.js`、`lib/tide-verification.test.mjs`、`product-blueprints/frontend-solution.evidence.json`、`scripts/facet-service.mjs`、`scripts/facet-service.test.mjs`、`scripts/frontend-ci-evidence-ingest.mjs`、`scripts/lib/worktree-clone-dedupe.mjs`、`scripts/tide-launch.sh`、`scripts/tide-slot-supervisor.sh`、`scripts/tide-slot-worker.mjs`、`scripts/tide-verification.mjs`、`scripts/tide-worktree-dedupe.mjs`、`scripts/tide-worktree-idle-retire.mjs`、`scripts/tide-worktree-maintenance.mjs`、`server/acp-local-harnesses.js`、`test/frontend-ci-evidence.test.mjs`、`verification/frontend-ci/index.json`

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
| ios | 8 | 29 | 8 | 85 | validationErrors=[] / ok=true / recordingsOk=true | `ios-e2e-evidence` (66.0 MB) |

- Android 能力覆盖：attachments、capture、charts、chat、i18n、navigation、pairing、zhiyu
- iOS 能力覆盖：attachments、capture、charts、chat、i18n、navigation、pairing、zhiyu
- 两端索引与商店上架材料副本：`app-e2e-53107078607/android/`、`app-e2e-53107078607/ios/`

## 4. 原始 artifacts 与复跑

| lane | artifact | id | 大小 | digest | 保留至 |
| --- | --- | --- | --- | --- | --- |
| mobile-gates | `mobile-viewport-evidence-ci-6151d418c142afa0e2e3c970445cdc200593d698` | 18388847331 | 3.5 MB | `sha256:8e6ad4ddb13bec7cfe8cbe0524513b350aee7cd85ba85f6605a5b9460615c784` | 2027-01-31T07:31:32Z |
| mobile-gates | `mobile-gate-evidence` | 18389145499 | 12.6 KB | `sha256:ea24610307c3e8ac44623e3702fe53e1fdb05a6464d973234cef34ddb30faacc` | 2027-01-15T07:31:31Z |
| app-e2e | `android-e2e-evidence` | 18389492649 | 2.2 MB | `sha256:0a4ffd15004e6f67402d56addcac1b31801a08f7a1eb0d180a4327554f497d99` | 2027-01-31T07:52:11Z |
| app-e2e | `ios-e2e-evidence` | 18390733437 | 66.0 MB | `sha256:634d02ebb6374a57c4886a2de621edd60bb36bf4bc6527bfc6512ec00c875f50` | 2027-01-31T08:21:40Z |

```bash
# 下载原始产物（GitHub CLI）
gh run download 53107074868 -R FindDataTechnology/platform -n mobile-viewport-evidence-ci-6151d418c142afa0e2e3c970445cdc200593d698 -D /tmp/ev-mobile
gh run download 53107074868 -R FindDataTechnology/platform -n mobile-gate-evidence -D /tmp/ev-parity
gh run download 53107078607 -R FindDataTechnology/platform -n android-e2e-evidence -D /tmp/ev-android
gh run download 53107078607 -R FindDataTechnology/platform -n ios-e2e-evidence -D /tmp/ev-ios
# 重新生成/刷新证据包（CI 同款入口）
gh workflow run frontend-evidence.yml -R FindDataTechnology/platform --ref main
```

> 注：iOS 原始证据解压约 300MB；仓库只提交从 artifact 原样提取的 json/md 清单，不提交截图/录屏二进制。逐文件 sha256/bytes 在 manifest 与各 index.json 中。

## 5. 与 verify / 看板 / 教程的关联

- manifest.verification 指向 `product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence` 的 `us-frontend-ci-evidence.A1`，带 `criteriaHash=1eec3fe636315afd`；Tide 侧 ingest 会把它写入 `product-blueprints/frontend-solution.evidence.json`。
- 同一份证据还会打包成 `verify-evidence-bundle-frontend-ci-evidence`（verify-evidence-bundle/1，含 22 张视口截图 + 两端 58 张检查点截图 + 16 段录屏），由 Tide 侧导入证据根后进入看板客户证据页。
- 面向客户的逐步讲解见 `tutorial.md`；机器可读的客户投影见 `customer-view.json`。


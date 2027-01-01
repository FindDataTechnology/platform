# 前端 CI 证据索引（frontend-ci-evidence/1）

> 自动生成，勿手改。由 `.github/workflows/frontend-evidence.yml` 在 GitHub Actions 中运行 `scripts/frontend-ci-evidence.mjs`，从真实 GitHub Actions artifacts 校验并生成；随后 `scripts/frontend-ci-evidence-ingest.mjs` 将它回写到仓库、蓝图证据 sidecar 与看板证据根。

## 本次证据

- 生成时间：`2027-01-01T13:16:22Z`
- 对应公开快照提交：`221a9bbf93583b52447d2e548bb69f51da7f3197`
- 契约：`product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence` → story `us-frontend-ci-evidence` / 场景 `A1`（criteriaHash `1eec3fe636315afd`）
- 证据判定：**pass**
- 汇总工作流运行：https://github.com/FindDataTechnology/platform/actions/runs/53143735463

- `mobile-gates`：run [53138631404](https://github.com/FindDataTechnology/platform/actions/runs/53138631404)（#26，success，head `186fb041bdc4fe43b8b79598000432d13ab8dd15`，event push）
- `app-e2e`：run [53138631407](https://github.com/FindDataTechnology/platform/actions/runs/53138631407)（#288，success，head `186fb041bdc4fe43b8b79598000432d13ab8dd15`，event push）

### 证据为何对当前快照有效

`evidenceValidity` 记录了两条 lane 各自的触发路径与 `git diff --name-only <laneHead>..<sourceMainCommit>` 的实际变更文件：复用旧 run 时，只有变更完全不命中该 lane 的触发路径才接受，否则生成直接 fail-closed（`LANE_STALE`）。

- mobile-gates：reused（无触发路径变更；比对 9 个文件）
- app-e2e：reused（无触发路径变更；比对 9 个文件）
- 自证据 commit 以来的全部变更路径：`BUILD-INFO.json`、`docs/domain-patterns/ability-composition-requirement.md`、`lib/ci-path-tier.test.mjs`、`scripts/check-locales.js`、`scripts/locale-parity.mjs`、`scripts/test-locale-parity-gate.mjs`、`scripts/test-story-gate-stale-worktree.mjs`、`scripts/tide-run-backlog.mjs`、`scripts/unit-shard.mjs`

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

逐路由的完整 json/md 与 22 张截图在 mobile-gates artifacts 中；索引副本在本目录的 `mobile-gates-53138631404/`。

## 3. 模拟器证据（app-e2e）

| 平台 | flows | 检查点截图 | 录屏 | 文件数 | 校验 | artifact |
| --- | --- | --- | --- | --- | --- | --- |
| android | 8 | 29 | 8 | 69 | validationErrors=[] / ok=true / recordingsOk=true | `android-e2e-evidence` (2.2 MB) |
| ios | 8 | 29 | 8 | 85 | validationErrors=[] / ok=true / recordingsOk=true | `ios-e2e-evidence` (62.3 MB) |

- Android 能力覆盖：attachments、capture、charts、chat、i18n、navigation、pairing、zhiyu
- iOS 能力覆盖：attachments、capture、charts、chat、i18n、navigation、pairing、zhiyu
- 两端索引与商店上架材料副本：`app-e2e-53138631407/android/`、`app-e2e-53138631407/ios/`

## 4. 原始 artifacts 与复跑

| lane | artifact | id | 大小 | digest | 保留至 |
| --- | --- | --- | --- | --- | --- |
| mobile-gates | `mobile-viewport-evidence-ci-186fb041bdc4fe43b8b79598000432d13ab8dd15` | 18400214387 | 3.5 MB | `sha256:1f7c58993f645142e4b6adcce58f02107d676b7211d95fa62cddc783e4a103e6` | 2027-01-31T12:31:59Z |
| mobile-gates | `mobile-gate-evidence` | 18400832714 | 12.6 KB | `sha256:8f662b7b4d73e84d0105273b851797e3da15700bb1d32c57a0440bc224741cf8` | 2027-01-15T12:31:58Z |
| app-e2e | `android-e2e-evidence` | 18402361496 | 2.2 MB | `sha256:88319532c620a94bc6ebc3ea1bfe8c372fcdaf4a80a47e29fec477fbdf73e51b` | 2027-01-31T12:56:42Z |
| app-e2e | `ios-e2e-evidence` | 18402403726 | 62.3 MB | `sha256:38a8f2b8d8b1b95134681de5f57abd5b7bbb03020919a63e1776a238ce54268f` | 2027-01-31T13:15:11Z |

```bash
# 下载原始产物（GitHub CLI）
gh run download 53138631404 -R FindDataTechnology/platform -n mobile-viewport-evidence-ci-186fb041bdc4fe43b8b79598000432d13ab8dd15 -D /tmp/ev-mobile
gh run download 53138631404 -R FindDataTechnology/platform -n mobile-gate-evidence -D /tmp/ev-parity
gh run download 53138631407 -R FindDataTechnology/platform -n android-e2e-evidence -D /tmp/ev-android
gh run download 53138631407 -R FindDataTechnology/platform -n ios-e2e-evidence -D /tmp/ev-ios
# 重新生成/刷新证据包（CI 同款入口）
gh workflow run frontend-evidence.yml -R FindDataTechnology/platform --ref main
```

> 注：iOS 原始证据解压约 300MB；仓库只提交从 artifact 原样提取的 json/md 清单，不提交截图/录屏二进制。逐文件 sha256/bytes 在 manifest 与各 index.json 中。

## 5. 与 verify / 看板 / 教程的关联

- manifest.verification 指向 `product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence` 的 `us-frontend-ci-evidence.A1`，带 `criteriaHash=1eec3fe636315afd`；Tide 侧 ingest 会把它写入 `product-blueprints/frontend-solution.evidence.json`。
- 同一份证据还会打包成 `verify-evidence-bundle-frontend-ci-evidence`（verify-evidence-bundle/1，含 22 张视口截图 + 两端 58 张检查点截图 + 16 段录屏），由 Tide 侧导入证据根后进入看板客户证据页。
- 面向客户的逐步讲解见 `tutorial.md`；机器可读的客户投影见 `customer-view.json`。


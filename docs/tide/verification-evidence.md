# Tide 验证证据闭环：测试绑定蓝图、CI 留证与迭代回写

> 状态：v1（2026-12-30）。对应蓝图故事 `us-tide-verification-evidence-loop`（`product-blueprints/tide.yaml` v67）。本文说明如何把仓内测试与蓝图故事/验收场景固定关联、在 CI 中留存截图与录屏、把每次 CI 结果固化成不可篡改的迭代记录与客户可读证据包，并把最新状态回写到蓝图 sidecar 与看板客户证据页。

## 1. 解决什么问题

过去的验证状态是分散的：

- 测试代码存在，但不知道它验收的是哪条蓝图故事/哪个场景；蓝图完成度靠人说明。
- CI 只留下红色/绿色与日志，没有截图、录屏，用户看不到“本次迭代之后软件实际长什么样”。
- 老测试不会随迭代自动更新验证状态；某场景改了口径，旧证据仍然显示通过。
- 视觉类验收（看板、页面、交互）缺少可核对的真实渲染结果，很容易只测 API 就宣称完成。

现在用一条 fail-closed 的固定链路收敛：

```
verification/verification.yaml（测试 ↔ 蓝图故事场景绑定清单）
        │
        ├─ gates job：validate（硬闸） + run-node（TAP 日志原始证据）
        ├─ e2e shard 1：browser-specs 映射的 Playwright 用例（截图+录屏+JSON）
        └─ verification-evidence job：sync → 迭代目录 iteration.json/md
                + 客户证据包 bundle.json（verify-evidence-bundle/1 + import-receipt）
                + upload artifact `tide-verification-evidence`
                        │
                        ▼
Tide 侧 / 迭代收尾：scripts/tide-verification.mjs ingest --repo <owner/name> --run-id <id> --commit <sha>
        │
        ├─ 重新 sync 到仓库 verification/iterations/<iterationId>/（附件按 sha256 固化）
        ├─ 更新 verification/iterations/index.json
        ├─ 更新 product-blueprints/<blueprint>.evidence.json sidecar（带 criteriaHash）
        └─ 可选复制到 --evidence-root 供看板 /api/tide/evidence-bundles 展示
```

## 2. 绑定清单：verification/verification.yaml

schema 为 `tide-verification-manifest/1`，`bindings[]` 每条把一个蓝图验收场景绑定到一个或多个真实测试文件：

```yaml
schema: tide-verification-manifest/1
version: 1
updated: '2026-12-30'
bindings:
  - id: verification-loop-browser
    blueprint: product-blueprints/tide.yaml
    story: us-tide-verification-evidence-loop
    scenario: A1
    title: 验证绑定与迭代记录 fail-closed 核心
    evidenceMode: mock          # real | mock | mixed；mock/mixed 必须写 note
    note: 使用临时工作区与合成夹具检验校验逻辑。
    visual: true                # 可选；true 时缺少截图或录屏不得判通过
    tests:
      - kind: node
        file: lib/tide-verification.test.mjs
      - kind: playwright
        file: e2e/tide-verification-evidence.spec.js
        titleIncludes: Tide 看板客户证据页展示迭代验证证据
```

校验规则（`validateManifest`，任何失败都会让 `validate` 与 CI 的 manifest 硬闸失败）：

- manifest schema/version 必须正确；`bindings[].id` 唯一；
- `blueprint` 文件存在，`story` 是蓝图中的真实故事，`scenario` 是该故事的真实验收场景（`A1`/`A2`...）；
- `tests[].file` 相对 workspace 存在；`kind` 只能是 `node`/`playwright`；`evidenceMode` 只能是 `real`/`mock`/`mixed`，`mock`/`mixed` 必须写 `note`；
- 至少一条绑定、至少一个测试；`visual:true` 绑定必须包含 playwright 测试。

新增/修改测试时的固定要求：**改测试的同时更新绑定清单，或明确说明为何没有对应蓝图场景**。不接受测试与蓝图长期失联。

## 3. 固定 CI 环节（.github/workflows/ci.yml）

每次 `gates` / `e2e` 运行都会自动产出原始验证证据，不依赖个人本地跑：

| 环节 | 位置 | 行为 |
| --- | --- | --- |
| 绑定清单硬闸 | `gates` job `Verification manifest` | `node scripts/tide-verification.mjs validate`，失败直接让 gates 失败（无 continue-on-error） |
| node 映射测试 | `gates` job `Verification mapped node tests` | `run-node` 执行所有 `kind: node` 文件并保留 TAP 日志，产出 `verification-artifacts/node/node-results.json`；上传 `verification-node-raw`（3 天） |
| 浏览器映射测试 | `e2e` shard 1 `Verification evidence browser specs` | 设置 `PW_VERIFY_EVIDENCE_DIR=verification-artifacts/browser`、`PLAYWRIGHT_JSON_OUTPUT_NAME=.../playwright.json`，只跑 `browser-specs` 枚举出的 Playwright spec；`playwright.config.js` 在证据模式下开启 `screenshot:"on"`、`video:"on"` 并使用独立 `outputDir`；随后 `rewrite-report` 把 JSON 里的绝对附件路径改为相对路径；上传 `verification-browser-raw`（3 天） |
| 聚合与迭代记录 | `verification-evidence` job（needs gates/e2e） | 下载两份 raw artifact（缺失时写入空结果占位，绝不沿用旧绿），执行 `sync --out verification-artifacts/iteration`，生成 `iteration.json`、`iteration.md`、`bundle.json`、`bundle-spec.json`、`import-receipt.json`（CI run）、`summary.md`、`customer-view.json`、`customer-view.html`；上传 `tide-verification-evidence`（7 天，包含 raw + iteration）；把 `iteration.md` 写入 job summary；`sync` 判定非通过则本 job 失败 |

约束与语义：

- `verification-evidence` job 只在 `gates` 成功且 `e2e` 未被跳过时运行；任一映射测试失败、缺失、或 visual 绑定缺截图/录屏，最终 job 直接失败，不会静默“保留上一轮绿色”。
- CI 内的迭代记录绑定 `GITHUB_SHA`（公开快照 commit）与 `GITHUB_RUN_ID`，并把原始结果与附件一并打进 artifact，保证脱离 CI runner 仍可复验。
- CI 不直接写回私有主干仓库；把最新证据写回仓库与看板的固定入口是 Tide 侧 `ingest`（见下一节）。

## 4. Tide 侧 ingest：把 CI 结果写回仓库、蓝图 sidecar 与看板

集中验证或任意 GitHub Actions run 完成后，在 workspace 根目录执行：

```bash
node scripts/tide-verification.mjs ingest \
  --repo FindDataTechnology/platform \
  --run-id <github-run-id> \
  --commit <verified-commit-sha> \
  --workspace <repo-dir> \
  --evidence-root <facet-evidence-dir>
```

`ingest` 做四件事：

1. 用 `gh run download <runId> -R <repo> -n tide-verification-evidence -D <tmp>` 下载 artifact，定位 `node-results.json` 与 `playwright.json`（相对附件路径指向 artifact 内文件）。
2. 在 workspace 重新执行 `sync`，生成不可变迭代目录 `verification/iterations/ci-<runId>/`：
   - `iteration.json`（schema `tide-verification-iteration/1`，含 `commit/branch/runId/repo/runUrl/executedAt`、每个 binding 的评估结果、附件 sha256/字节数、整体 verdict）；
   - `iteration.md`（人可读摘要：场景、通过/失败、证据模式、截图/录屏与失败原因）；
   - 固化的附件文件（`attachments/<sha256>-<name>`）；
   - 客户证据包 `bundle.json` / `bundle-spec.json` / `import-receipt.json`（CI run 必带 provenance 回执）/ `summary.md` / `customer-view.json` / `customer-view.html`。
3. 更新 workspace 状态（`--update-workspace` 在 ingest 中固定为 true）：
   - `verification/iterations/index.json`（schema `tide-verification-index/1`，记录历史迭代、verdict、commit、runUrl、summary、目录）；
   - `product-blueprints/<blueprint>.evidence.json` sidecar：本次**通过**的绑定写入带 `criteriaHash` 的证据条目；**失败/缺失的绑定会先移除旧的 `source:"tide-verification"` 条目**（保留其他手工证据），避免假绿；
   - `criteriaHash = scenarioHash(story, scenario)`：蓝图故事/场景文本一改，旧 sidecar 证据自动失配（`verify` / `tide-blueprint` 检查失败），必须重跑 CI 并 ingest 新证据。
4. 若传 `--evidence-root`，把本次迭代目录（含 bundle 与附件）复制到 `<evidence-root>/tide-verification-<iterationId>/`，供现有看板 API `/api/tide/evidence-bundles`、`/api/tide/evidence-bundle`、`/api/tide/evidence` 扫描、校验 provenance 与展示。

离线/本地迭代验收也可直接执行 `sync`：

```bash
node scripts/tide-verification.mjs run-node --out verification-artifacts/node
PW_VERIFY_EVIDENCE_DIR=verification-artifacts/browser \
PLAYWRIGHT_JSON_OUTPUT_NAME=verification-artifacts/browser/playwright.json \
  npx playwright test --project=fast --reporter=json e2e/tide-verification-evidence.spec.js
node scripts/tide-verification.mjs rewrite-report \
  --report verification-artifacts/browser/playwright.json --root verification-artifacts/browser
node scripts/tide-verification.mjs sync \
  --results verification-artifacts/node/node-results.json \
  --results verification-artifacts/browser/playwright.json \
  --out verification/iterations/local-<id> \
  --iteration-id local-<id> \
  --commit "$(git rev-parse HEAD)" \
  --update-workspace --evidence-root <facet-evidence-dir>
```

每次验收：

```bash
node scripts/tide-verification.mjs verify --iteration-dir verification/iterations/<id> --workspace <repo-dir>
```

`verify` 会重新检查附件存在与 sha256/bytes、bundle 结构与完整性、provenance/import receipt、customer view 脱敏、以及 sidecar 的 `criteriaHash`；失败或缺失的绑定不能作为通过证据保留。

## 5. 失败与缺失的判定口径

- binding 的每个测试 selector 都必须找到且通过；找不到测试、测试失败/超时、结果文件缺失都计 `fail/blocked`，不当作通过。
- `visual:true` 绑定必须同时有至少一张截图（png/jpg/jpeg/webp）和一段录屏（webm/mp4），否则该 binding 失败；仅有文字日志不算视觉证据。
- `evidenceMode=mock|mixed` 必须在清单中写清 note，并在迭代记录和看板摘要中标明；不得冒充真实环境验证。
- 迭代目录默认不可覆盖（除非显式 `--force`）；每次 CI run 生成独立目录并追加到 `verification/iterations/index.json`，形成可追溯迭代历史。
- 失败的重跑会撤掉对应场景旧 sidecar 证据；直到新的通过证据生成并重新 ingest 才恢复。

## 6. 看板与客户可见面

现有看板 `#/tide?view=evidence`（API `/api/tide/evidence-bundles`）直接消费 `--evidence-root` 下的客户证据包：

- 每个 bundle 展示客户化标题/摘要/场景数/附件数；展开后按验收场景展示通过状态、截图与录屏；
- `/api/tide/evidence` 提供附件读取，已支持 png/jpg/jpeg/webp/gif/mp4/webm 等 MIME；客户视图只包含脱敏后的标题/摘要/场景说明，不泄漏内部路径或 artifact 列表；
- 新增的 playwright 绑定用例 `e2e/tide-verification-evidence.spec.js` 在真实 facet shell 中渲染该客户证据页并录制截图+录屏，证明看板确实能展示迭代证据，而不是只有后端 JSON。

## 7. 测试与代码位置

| 文件 | 作用 |
| --- | --- |
| `verification/verification.yaml` | 当前仓内测试↔蓝图故事场景绑定清单 |
| `lib/tide-verification.js` | manifest 校验、结果归一化、迭代 sync、附件哈希固化、bundle/provenance、sidecar/index、verify、ingest |
| `scripts/tide-verification.mjs` | CLI：validate / browser-specs / run-node / rewrite-report / sync / verify / ingest |
| `lib/tide-verification.test.mjs` | 核心 fail-closed 测试（清单校验、结果归一化、同步防假绿、篡改/缺录屏检测、真实子进程执行、mock ingest） |
| `facet/tide-verification-route.test.mjs` | 真实 sync 产物 → 看板客户证据列表/详情/图片/录屏路由集成测试 |
| `e2e/tide-verification-evidence.spec.js` | 看板客户证据页真实渲染 + 截图/录屏 e2e |
| `playwright.config.js` | `PW_VERIFY_EVIDENCE_DIR` 证据模式（screenshot/video on + 独立 outputDir） |
| `facet/tide-overview-routes.js` | `/api/tide/evidence` MIME 表补充 `.webm` |
| `.github/workflows/ci.yml` | gates 清单硬闸 + node 原始证据；e2e shard 1 浏览器证据；verification-evidence 聚合迭代记录与 artifact |

## 8. 迭代机制（长期怎么运转）

1. **每次迭代/每次 CI**：自动生成新的 `tide-verification-evidence` artifact 与 `iteration.md` 摘要；job summary 可直接看到本次通过/失败场景与视觉证据数量。
2. **每次落地/发布收尾**：Tide 侧执行 `ingest --evidence-root <facet-evidence-dir>`，新迭代目录进入 `verification/iterations/`，sidecar 与看板客户证据页同步更新；失败场景会撤掉旧绿。
3. **蓝图或场景文本变更**：`criteriaHash` 自动使旧 sidecar 证据失效；修改蓝图时必须同时补充/更新 `verification/verification.yaml` 绑定与对应测试，再跑 CI 生成新证据。
4. **历史测试补挂**：按文件级 selector 先把既有测试加入清单（`kind: node, file` 或 `kind: playwright, file`），需要精确到用例时加 `titleIncludes`；视觉相关场景补 playwright 用例并标 `visual:true`，逐步消除“有测试但无验证记录”的空白。
5. **看板巡检**：`verification/iterations/index.json` 显示最近迭代的 verdict、commit、runId/runUrl 与通过场景数；`verify` 失败或 sidecar 空白的场景就是下一轮补齐清单。
6. **真实 CI 样例与迭代记录**：见 `docs/tide/iterations/tide-verification-evidence-20261230/README.md` 与已落仓的 `verification/iterations/ci-52673391903/`（真实 GitHub Actions run，6/6 场景通过，含客户可见截图与录屏）。

## 9. 自动回写与严格门禁（us-tide-verification-auto-ingest）

### 9.1 `ingest-latest`：自动发现最新成功 CI run

```bash
node scripts/tide-verification.mjs ingest-latest \
  --repo FindDataTechnology/platform --workflow ci.yml \
  [--workspace <repo-dir>] [--evidence-root <facet-evidence-dir>] \
  [--run-id <id>] [--dry-run] [--json]
```

- 通过 `gh run list` 查询最近 run，只选择 `status=completed` 且 `conclusion=success` 的最新一条；
  失败、进行中以及 `runId` 已记录在 `verification/iterations/index.json` 的 run 会被忽略（幂等）。
- 未 ingest 的 run 复用现有 `ingest`/`sync` 链路，以 `iterationId=ci-<runId>` 回写
  `verification/iterations/ci-<runId>/`、`verification/iterations/index.json` 与蓝图 sidecar；
  `--dry-run` 只输出选择结果不下载/不写盘，`--run-id` 指定具体成功 run，失败返回非零。

### 9.2 迭代摘要 command 列与 `verify --require-pass`

- `sync`/`ingest` 生成的 `summary.md` 的 checks 表 `command` 列显示每条绑定实际绑定的测试选择器
  （如 `node:tests/demo.test.mjs`、`playwright:e2e/demo.spec.js#~Demo evidence screen`），
  `bundle.json` 的 `checks[].command` 同步记录。
- `verify` 默认保持兼容退出码（结构完整但 `verdict=blocked` 仍退出 0）；
  `verify --require-pass` 要求 `verdict=pass`，否则退出非零并在输出中输出
  `strictGateFailed: true` 与「严格门禁失败」提示。

### 9.3 集中验证成功后自动 ingest

`scripts/tide-sprint-central-verify.mjs` 在 GitHub Actions `ci.yml` 结论为 success、且 landing 工作树存在
`verification/verification.yaml` 时，会在删除 preview 分支之前调用可注入的 `ingestVerification`
（默认 `ingestVerificationRun({ updateWorkspace:false })`：下载 `tide-verification-evidence` artifact，
使用临时 outDir，仅把客户证据包复制到 `<FACET_EVIDENCE_DIR 或 --evidence-root>/tide-verification-ci-<runId>/`）。
返回的 verdict JSON 增加 `verificationIngest: { ok, iterationId, evidenceCopyDir, verdict, customerVisible }`；
ingest 抛错或 verdict 不是 pass 时 fail-closed：`ok=false`、`error.code=VERIFICATION_INGEST_FAILED`，
不把无证据批次放行。

### 9.4 本机 macOS 定时自动回写（LaunchAgent）

```bash
# 手动执行一轮（--dry-run 只看选择结果，--no-push 只本地提交不推送）
node scripts/tide-verification-auto-ingest.mjs \
  --workspace <independent-checkout-dir> [--evidence-root <facet-evidence-dir>] [--dry-run] [--no-push]

# 安装/预览/卸载 LaunchAgent（默认每 300 秒 = 5 分钟运行一次）
scripts/install-tide-verification-auto-ingest-launchd.sh --install \
  --workspace <independent-checkout-dir> [--evidence-root <facet-evidence-dir>]
scripts/install-tide-verification-auto-ingest-launchd.sh --print
scripts/install-tide-verification-auto-ingest-launchd.sh --uninstall
```

- 日志写入 `~/.facet/logs/tide-verification-auto-ingest.log`；无新记录时成功退出 0 且不触碰 git。
- 脚本只 `git add` 本次自己产出的证据文件：`verification/iterations/ci-<runId>/`、
  `verification/iterations/index.json` 与蓝图 sidecar（`product-blueprints/*.evidence.json`），
  提交后以有界重试 push 到 `gitee main`，不会提交无关变更。
- 新增测试：`lib/tide-verification-auto-ingest.test.mjs`（选择/幂等/注入 fake gh/download/sync、
  plist 生成/命令装配/无新记录路径）、`lib/tide-verification.test.mjs`（summary command 列、
  `verify --require-pass` 两种退出码、临时 outDir + evidenceRoot 复制）、
  `test/sprint-central-verify.test.mjs`（集中验证自动 ingest 顺序/摘要/fail-closed）。

## 10. 实现时门禁：可验证性原则（写测试即写证据）

`scripts/check-verifiability.mjs` 把「先判据后实现、测试同批绑定证据」做成提交前/PR 可执行的机检，避免实现完成后再补测试：

```bash
node scripts/check-verifiability.mjs --base origin/main --head HEAD
node scripts/check-verifiability.mjs --changed-files changed.txt --json
node --test scripts/test-verifiability-gate.mjs
```

- **UI 面改动**（`web/src/**`、`facet/web/src/**`、`packages/core/src/shared/components/**`）：必须同批新增/修改一个 `visual: true` 的 Playwright binding 及其测试文件，否则 `UI_CHANGE_WITHOUT_VISUAL_EVIDENCE_BINDING`。
- **非 UI 源码改动**（`server/`、`lib/`、`facet/`、`packages/core/src/`、`web/src/`、`gateway/`）：必须同批新增/修改至少一个被 `verification/verification.yaml` binding 引用的测试，否则 `SOURCE_CHANGE_WITHOUT_BOUND_TEST`。
- **改动测试**：任何新增/修改的测试文件必须被至少一个 binding 引用，否则 `CHANGED_TEST_NOT_BOUND_TO_BLUEPRINT`（不进 Tide 验证链路的测试不算交付）。
- **临时豁免**：只能写进 `verification/verifiability-waivers.json`，每条必须有 `files[]`、`reason`、`owner` 和未来时间的 `expires`；缺字段或过期直接 `INVALID_OR_EXPIRED_VERIFIABILITY_WAIVER`，不得口头豁免。
- **CI 接入**：`.github/workflows/ci.yml` 的 `gates` job 在 pull request 上运行该机检；本地提交前应主动跑同一命令。通过后仍由既有 `tide-verification validate` / `run-node` / Playwright 证据模式 / `sync` 生成迭代记录与客户证据包。

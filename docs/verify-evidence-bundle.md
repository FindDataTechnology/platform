# Verify Evidence Bundle（验收证据包）

> schema：`verify-evidence-bundle/1`（清单） + `verify-evidence-customer/1`（客户投影）
> 代码：`lib/verify-evidence-bundle.js`、`scripts/verify-evidence-bundle.mjs`、`schemas/verify-evidence-bundle-1.schema.json`、`facet/tide-overview-routes.js`
> 首份样板包：[`docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/`](verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/)

## 为什么要有它

验证岗已经会把截图/录屏落到 `FACET_EVIDENCE_DIR`，看板也能看单张图；但“一次验证的完整交代”还散落在
回复、测试输出、截图和口头说明里。这个 bundle 把一次验证收成一个**可校验、可复现、可脱敏展示**的目录：

- **钉死对象**：commit、环境、时间、验证人、verdict 都在清单里，不漂浮。
- **诚实标注**：每个场景必须声明 `evidenceMode`（`real` / `mock` / `mixed`）；`mock` 与 `mixed` 必须写 `note` 说明哪些是真的、哪些是假的。
- **字节可验**：每个 artifact 钉 `sha256` + `bytes`；复核时重新哈希，文件缺失/被改/路径越界一律失败。
- **客户视图是显式投影**：只输出 `customerView.scenarioIds` 里且 `result=pass` 的场景，只输出 `visibility="customer"` 的 artifact；步骤、commit、内部 trace 都不进客户投影；发布前再扫描邮箱/令牌/JWT 等敏感串，命中即拒绝。

> 注意：本 schema 叫 `verify-evidence-bundle/1`，与 FACET 内核 run-card 用的 `evidence-bundle/1`（`candidate/evidence-bundle-1.schema.json`）不是同一个东西，不要混用。

## 目录结构

```
<change>-<date>/
  spec.json                 # 编写用的输入（可选提交；bundle build 吃它）
  bundle.json               # 正式清单 verify-evidence-bundle/1（提交）
  summary.md                # 人读摘要（提交）
  customer-view.json        # 可选：客户投影（visible=true 才有）
  customer-view.html        # 可选：自包含客户展示页（相对路径引用截图，本地直接打开即可）
  shots/...                 # 截图、录屏
  traces/...                # 命令输出、请求体、日志（通常 internal）
  repro/...                 # 复现脚本（通常 internal）
```

## 清单字段（`verify-evidence-bundle/1`）

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `schema` | 是 | 固定 `verify-evidence-bundle/1` |
| `bundleId` | 是 | 证据包 id（唯一、可读） |
| `changeId` | 是 | 对应 Tide change / 工作项 |
| `taskId` / `storyId` | 否 | 对应任务 / 蓝图故事 |
| `title` | 是 | 验证主题 |
| `commit` | 是 | 7–40 位 git sha |
| `branch` / `ciRunId` | 否 | 分支、CI run |
| `environment` | 是 | `{name, kind: local\|staging\|production\|ci, ...}` |
| `executedAt` | 是 | ISO 时间（建议带时区） |
| `verifier` | 是 | 验证人 / 角色 |
| `verdict` | 是 | `pass \| fail \| blocked` |
| `summary` | 是 | 一句话结论 |
| `checks` | 否 | `[{name, status, command?, detail?}]`，`status: pass\|fail\|blocked\|skipped` |
| `scenarios` | 是 | 至少 1 个，见下 |
| `redactions` | 否 | 脱敏说明（**会进客户投影**，文字本身也不能含邮箱/令牌） |
| `customerView` | 否 | `{visible, title, summary, highlights[], scenarioIds[]}`；`visible=true` 时必须给 title/summary/highlights/scenarioIds |
| `repro` | 是 | `{commands: [...], notes?}`，至少一条命令 |

### 场景（scenario）

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` / `title` | 是 | 场景标识与标题；`customerTitle` 可选，为客户视图展示名 |
| `acceptance` | 否 | 对应蓝图验收场景，`["<storyId>.<scenarioId>"]`（单个字符串也可）；当 bundle/映射有 `storyId` 时可简写为 `["<scenarioId>"]`。仅 `result=pass` 的场景会转成 story evidence |
| `result` | 是 | `pass \| fail \| blocked \| skipped` |
| `evidenceMode` | 是 | `real \| mock \| mixed`；`mock`/`mixed` 必须有 `note` |
| `note` | 视情况 | 说明真实/模拟分层（mock/mixed 必填） |
| `steps` | 是 | 非空字符串数组（内部步骤，不进客户视图） |
| `expected` / `actual` | 是 | 预期与实际（客户视图也展示） |
| `artifacts` | 是 | `pass`/`fail` 场景至少 1 个 artifact |

### Artifact

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 场景内唯一 |
| `kind` | 是 | `screenshot \| video \| trace \| log \| doc \| other` |
| `path` | 是 | 相对 bundle 目录的安全路径（禁止 `..`、绝对路径、反斜杠） |
| `sha256` / `bytes` | 是 | 文件内容的 sha256（hex）与字节数，校验时重算 |
| `caption` | 是 | 说明文字 |
| `visibility` | 是 | `internal \| customer`（默认 internal；客户视图只留 customer） |
| `redacted` | 否 | 是否已脱敏 |

`customerView` 额外约束：`scenarioIds` 引用的场景必须存在且 `result=pass`；至少有一个 `visibility="customer"` 的 artifact；`buildCustomerView` 会丢掉 `steps`、`commit` 等内部字段。

**CI 场景 → 蓝图故事验收的对应关系（`scenario.acceptance`）**：CI 的截图/录屏只证明它自己的场景，不会自动算作某个 user story 的证据。在受管映射 `verify-evidence-map.json` 或 spec 的场景里显式写 `acceptance`，把该 CI 场景挂到蓝图验收场景上：

```json
{
  "id": "mobile-long-recording",
  "acceptance": ["us-mobile-voice-recording.A1", "us-mobile-voice-recording.A2"],
  "result": "pass"
}
```

- 来源可以是一个 bundle 对应多个故事/场景（逐条写完整 `<storyId>.<scenarioId>`），也可以只在顶层写 `storyId` 后简写场景 id；格式非法（如既无 `storyId` 又写成不带点的 `["A1"]`）在 bundle 编译/校验时直接拒绝，不会静默忽略。
- gate 的 `verify-evidence-bundle` check 通过后，`check.evidence.storyEvidence` 会列出所有 `result=pass` 且带 `acceptance` 的场景；`evidenceFromGate()` 把它们投影成 `kind: "verify-evidence-bundle"` 的证据条目，进入 `storyVerdict` 的证据覆盖计算。**未写 `acceptance` 的绿色 bundle 不会产生 story evidence**；`result != pass` 的场景或未通过 gate 的 bundle 也不会。
- 映射里的 `acceptance` 会随 `mapping-spec.json` 快照一起进入 provenance 校验；写错语义、改映射后忘记重新映射会表现为证据缺失或 `stale`，按原有映射生命周期处理。

## 客户投影（`verify-evidence-customer/1`）

```json
{
  "schema": "verify-evidence-customer/1",
  "bundleId": "...",
  "title": "...",
  "outcome": "pass",
  "outcomeLabel": "已通过验收",
  "summary": "...",
  "highlights": ["..."],
  "verifiedAt": "...",
  "environment": "...",
  "scenarios": [
    {
      "id": "ui-flow",
      "title": "...",
      "result": "pass",
      "evidenceMode": "mixed",
      "note": "...",
      "expected": "...",
      "actual": "...",
      "artifacts": [
        { "id": "shot-01", "kind": "screenshot", "caption": "...", "url": "shots/01-....png", "sha256": "...", "bytes": 22396 }
      ]
    }
  ],
  "redactions": ["..."]
}
```

客户安全扫描（`validateCustomerView`）会拒绝出现以下任一模式的值：email、`Bearer ...`、`sk-...`、
JWT（`eyJ...`）、GitHub token（`ghp_...` 等）。命中时 `build` 直接失败，路由返回 `409 customer_view_unsafe`。

## CLI

```sh
# 1) 从 spec 构建：复制 artifact、算 sha256/bytes、写 bundle.json/summary.md/customer-view.*
node scripts/verify-evidence-bundle.mjs build --spec <spec.json> --out <bundle dir>

# 2) 校验结构 + 重新哈希磁盘文件
node scripts/verify-evidence-bundle.mjs validate <bundle.json> [--root <dir>]

# 3) 只重出客户投影（默认覆盖 bundle 同目录的 customer-view.json/.html）
node scripts/verify-evidence-bundle.mjs customer <bundle.json> [--out-json <file>] [--out-html <file>]
```

`spec.json` 的 schema 是 `verify-evidence-bundle-spec/1`：artifact 的 `src` 是源文件（相对 spec 目录或绝对路径），
`file` 是 bundle 内落点（缺省 screenshot→`shots/<id><ext>`、video→`clips/`、其他→`traces/`）；`src` 与落点相同则跳过复制
（方便直接维护已提交的 bundle 目录）。`build` 先做结构校验、再做完整性校验，最后才写文件；客户投影不安全会直接抛错、不落盘发布。

退出码：`0` 成功；`1` 校验/完整性/安全校验失败或用法错误。

## 看板读面：`GET /api/tide/evidence-bundle`

```
GET /api/tide/evidence-bundle?path=<相对 FACET_EVIDENCE_DIR 的 bundle.json 路径>
```

沿用 `/api/tide/evidence` 的 `authFail` 鉴权缝；其中 `evidenceRoot` 与 `/api/tide/evidence` 相同（`defaultEvidenceRoot()` / `FACET_EVIDENCE_DIR`）。

成功返回（不返回原始 manifest）：

```json
{
  "ok": true,
  "bundle": { "bundleId": "...", "changeId": "...", "title": "...", "commit": "...", "verdict": "pass", "executedAt": "...", "environment": {...}, "scenarios": 3, "artifacts": 9 },
  "customerView": { "schema": "verify-evidence-customer/1", "...": "..." }
}
```

客户视图里的 artifact `url` 是 `/api/tide/evidence?path=<相对 evidence root 的路径>`（已 URL 编码），可直接取图/视频/trace；
`/api/tide/evidence` 在原有 png/jpg/jpeg/webp/gif/mp4/json 之外补了 `.txt` / `.log` / `.md`（`text/plain; charset=utf-8`）。

失败码（全部 fail-closed）：

| 状态 | `error.reason` | 触发 |
| --- | --- | --- |
| 400 | `path_required` / `path_escapes_evidence_root` | 缺 `path`；路径逃出 evidence root |
| 415 | `bundle_manifest_must_be_json` | 路径不是 `.json` |
| 404 | `evidence_missing` | 清单文件不存在 |
| 422 | `invalid_verify_evidence_bundle` | JSON 非法或结构校验失败（`error.details` 列错误） |
| 409 | `artifact_integrity_failed` | artifact 缺失、大小或 sha256 不匹配、相对路径越界 |
| 404 | `customer_view_unavailable` | `customerView.visible !== true` |
| 409 | `customer_view_unsafe` | 客户投影扫描到邮箱/令牌等敏感串 |
| 503 | `evidence_root_unset` | evidence root 未配置 |

`Cache-Control: no-store`；成功返回的 `customerView.scenarios[].artifacts[].url` 可再经 `/api/tide/evidence` 读取文件字节。

### 列表：`GET /api/tide/evidence-bundles`

看板「客户证据」入口使用这个有界扫描的清单面（不返回原始 manifest、内部路径或跳过原因）：

- 扫描 evidence root 下最多 4 层、最多 100 个 `bundle.json`，跳过隐藏目录与 `node_modules`；
- 每个 bundle 复用 detail 路由同一道 `loadCustomerBundle` 安全闸；结构非法、`customerView.visible !== true`、完整性失败或客户投影含敏感串的只计入 `skipped`；
- 返回 `{ ok, sampledAt, count, skipped, bundles: [{ path, bundleId, title, summary, verdict, outcomeLabel, executedAt, environment, scenarioCount, artifactCount, highlights }] }`，按 `executedAt` 降序；
- `artifactCount` 只统计客户可见 artifact（internal trace 不计入）；`path` 可原样传给 detail 路由的 `path` 参数；
- evidence root 未设置返回 503 `evidence_root_unset`；目录不存在返回 200 空列表。

## 验证岗与 gate 接入

- `lib/verify-evidence-bundle.js` 导出 `VERIFY_EVIDENCE_GATE_CHECK_ID = "verify-evidence-bundle"`、`verifyEvidenceBundleInstructions(change, openspecRoot, { taskId })`、`evaluateVerifyEvidenceGate(...)` 与 `applyVerifyEvidenceGateCheck(gate, evaluation)`；四个必选检查 id（`file-whitelist / ci / acceptance / openspec`）保持不变，`verify-evidence-bundle` 作为附加 check 追加在 `gate.checks`。
- 验证提示词（combined judge prompt 与 `tide-run-backlog` 的 verifier prompt）注入同一段指令：bundle 默认落 `openspec/changes/<change>/notes/verify-evidence/bundle.json`；`commit` 取 `git rev-parse HEAD`；mock/mixed 必须写 note；UI diff（`web/**`、`facet/web/**`、`edge/routes/**`）必须有 `customerView.visible=true` 且至少 1 个客户可见 screenshot/video；bundle 未提交，由 tide 在 gate pass 后提交 `openspec/changes/<change>/`。
- `scripts/tide-regate.mjs` 对 verify 卡（`kind === "verify"` 或 `taskId` 以 `--review-verify` 结尾）且未带 `--merged` 时运行 `evaluateVerifyEvidenceGate`；失败经 `applyVerifyEvidenceGateCheck` 把 gate 置 `block` 并在 `missing` 追加 `verify-evidence-bundle`；`--evidence-bundle <path>` 可覆盖默认路径。`bundleCommitCandidates()` 接受“HEAD 向上、diff 仅限 `openspec/changes/<change>/` 的 notes-only 提交链”里的父 commit，避免 tide 自动提交 notes 后误报 commit mismatch。
- 真实 dry-run（2026-12-26，只读）：`node scripts/tide-regate.mjs bl-fix-ci-app-build-20261214--3.1 --dry-run --json` → `verdict=block`、`missing=["verify-evidence-bundle"]`，其余 5 项 checks 全 pass（`/tmp/tide-regate-verify-dryrun.out`）。

## 看板「客户证据」入口

- 路由深链：`#/tide?view=evidence`（等价 `#/fleets?view=evidence`）；Tide board 标签栏新增「客户证据 / Customer evidence」tab，五语言 key 已补齐（`facetFleets.humanBoard.tabEvidence` 等）。
- 页面数据只走 `/api/tide/evidence-bundles` 与 `/api/tide/evidence-bundle`，不读取内部 manifest；进入 tab 自动选中第一个 bundle，点卡片切换、点刷新重拉、选中 bundle 消失后自动回退到第一个。
- 每张卡片显示客户标题、`outcomeLabel`、客户可见 `scenarioCount`/`artifactCount`、环境与时间；详情区显示客户摘要、验收要点、每个场景的预期/实测/验证方式/note、客户可见截图或视频（截图可点开原图），与 `customer-view.html` 使用同一份客户投影。
- 真实浏览器实测（2026-12-26，独立 Facet 实例 `127.0.0.1:3231` + `FACET_WEB_DIST=facet/web/dist` + 临时 `FACET_EVIDENCE_DIR` 含首份样板包）：从 `#/tide` 点击「Customer evidence」→ hash 变为 `#/tide?view=evidence`；列表 1 张卡、1 个场景、4 个 artifact；4 张 390×844 截图 `naturalWidth=390 > 0`；刷新与 `#/tide?view=evidence` 深链均重现；无 pageerror。
- 回归测试：`node --test lib/verify-evidence-bundle.test.mjs facet/verify-evidence-bundle-route.test.mjs facet/evidence-route.test.mjs`（加上既有 tide-regate 回归；数字见提交记录）。

## 首份样板包

[`docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/`](verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/)

- 对应功能提交：`b54cdb4d4d0241897ddd105b5eeb52227400a8c9`（知语手机端录音转写与 AI 纪要进话题）。
- 三个场景：
  1. `ui-flow`（`evidenceMode: mixed`，**客户可见**）：真实 Expo Web 导出包 + Chrome 390×844 + 假麦克风点击长录音、暂停实时字幕、AI 纪要、编辑后送入话题；`/api/**` 由 `page.route` mock；4 张截图 `visibility=customer`。
  2. `http-e2e`（`evidenceMode: mock`，内部）：真实平台 voice 路由 + 真实 zhiyu gateway 入话题，LLM 走测试进程内 OpenAI 兼容 mock lane；`traces/http-e2e.txt` 为 3/3 实测输出。
  3. `checks`（`evidenceMode: real`，内部）：纪要单测 11/11、gateway 入站 3/3、App 单测 163/163、typecheck exit 0、证据包及既有证据路由测试 14/14；`traces/checks.txt` 保留真实输出与退出码。
- 直接看客户视图：用浏览器打开该目录下 `customer-view.html`（相对路径引用 `shots/`，无需服务）；或跑 `node scripts/verify-evidence-bundle.mjs validate .../bundle.json` 复核 9 个 artifact 的 sha256。
- 看板读面实测（把 evidence root 指到 docs 父目录即可，不需要复制）：
  ```sh
  node scripts/verify-evidence-bundle-smoke.mjs --root docs/verify-evidence-bundles \
    --path zhiyu-mobile-recording-minutes-20261226/bundle.json
  ```
  对真实样板包用 `GET /api/tide/evidence-bundle?path=zhiyu-mobile-recording-minutes-20261226/bundle.json` 实测返回
  `200`、`verdict=pass`、客户视图 `scenarios=1`、`artifacts=shot-01..04`，四张图经 `/api/tide/evidence` 均为 `200 image/png`
  （smoke 输出逐张打印 status/content-type/bytes）；而把 `spec.json` 当清单请求会得到 `422 invalid_verify_evidence_bundle`
  （2026-12-26 已在本地路由进程中验证）。

## GitHub Actions CI 产出与导入

GitHub Actions 与 Tide verify 解耦为三层：CI 只生产**原始材料**，Tide 导入层只做**来源可信校验**，Tide 映射层按 verify 侧的映射规则把原始材料映射为 `verify-evidence-bundle/1`。`tide-regate` 与客户证据看板消费的仍是同一个 bundle 路径，不感知 CI 细节。

### 1. CI 侧：上传原始 E2E 材料

使用可复用 workflow `.github/workflows/e2e-raw-evidence.yml`（`workflow_call`），由具体 E2E workflow 调用：

```yaml
jobs:
  e2e:
    uses: ./.github/workflows/e2e-raw-evidence.yml
    with:
      e2e_command: npm run e2e
      artifact_path: e2e-artifacts/
      # artifact_name: ci-evidence-raw
```

- workflow 不接收 `change_id`、`evidence_spec`、`verdict` 或客户视图配置，只负责检出被测 commit、运行 E2E、把原始文件上传为 artifact（默认名 `ci-evidence-raw`）。
- PR 事件检出 `github.event.pull_request.head.sha`（不用合成 merge commit），确保原始材料记录的 commit 与 Tide worktree HEAD 一致。
- E2E 产出的视频请转 `.mp4`（Playwright `.webm` 用 ffmpeg 转码；`/api/tide/evidence` 只支持 mp4 视频 MIME）。
- `if-no-files-found: error`：成功 run 必须真有原始材料，否则不产生可导入 artifact。

### 2. Tide 侧：导入原始材料（source adapter）

```sh
node scripts/tide-import-raw-evidence.mjs \
  --repo FindDataTechnology/platform \
  --run-id <github-run-id> \
  --change <change> \
  --workspace <tide-worktree> \
  [--artifact ci-evidence-raw] [--expected-commit <sha>] \
  [--workflow <name-or-path>] [--replace]
```

- 鉴权：`GITHUB_TOKEN` / `GH_TOKEN`，缺省回退 `gh auth token`；需要 `actions:read`。
- fail-closed 校验：run `completed + success`、workflow 白名单（可选）、artifact 未过期、zip 路径穿越/反斜杠/绝对路径/符号链接/大小上限、run 实际测试 commit 命中 workspace HEAD（或 `--expected-commit`）。
- 原始材料落盘：`<workspace>/.tide/evidence-raw/<change>/github-<runId>-<artifact>/files/`，旁边写 `import-receipt.json`（schema `ci-evidence-raw-import/1`），记录 GitHub run/artifact 来源、commit、每个文件的 `sha256/bytes` 清单。**不会写 gate 路径，也不要求 artifact 里有任何 Tide 文件。**
- 同内容重复导入幂等返回 `reused: true`，不同内容默认冲突（`EVIDENCE_DEST_CONFLICT`），需显式 `--replace`。
- 输出 JSON 包含 `rawDir`、`rawRoot`、`receiptPath`、`files`、`fileCount`、`commit`、`ciRunId` 等。

### 3. Tide 侧：建立并管理映射关系（`verify-evidence-map/1`）

映射关系是 Tide 侧受管的声明式配置，规范位置固定为 `openspec/changes/<change>/notes/verify-evidence-map.json`（随 change 进入仓库、可评审/可追溯），不再依赖临时手写文件：

- **移动端 `app-e2e` 专用导入器**：`node scripts/tide-import-mobile-evidence.mjs --repo <owner/repo> --run-id <id> --change <change-id> --workspace <worktree>` 会校验 run 成功状态与 `headSha`、下载 `android-e2e-evidence` / `ios-e2e-evidence`、校验 `mobile-e2e-evidence-index/1` 和全部截图/录屏 sha256，自动写入 canonical `verify-evidence-map.json`（每平台每 flow 一个场景，29 张截图 + 8 段录屏）并调用 `mapRawEvidenceToBundle` 产出 mapped bundle；单平台导入保留顶层 `storyId`（`us-mcd-android-cloud` / `us-mcd-ios-sim-evidence`），双平台在映射里保留 `storyMapping`。`e2e/mobile-checkpoints.json` 顶层的 `acceptanceByStory` 把故事映射到验收场景（当前两端均为 `A1`），导入器会自动给每个 flow 场景写入完整 `acceptance`（如 `["us-mcd-android-cloud.A1"]`），所以 CI 截图/录屏在 gate 通过后会直接产生对应 story evidence。缺录屏、run 失败、commit 不符、字节篡改都 fail-closed（缺录屏为 `blocked`）；离线可用 `--dir <evidence-dir> --platform <android|ios>`。详见 `docs/zhiyu-mobile-device-walkthrough.md` §4.4。

- schema `verify-evidence-map/1`：声明 `mappingId`、`changeId`、`title`、`verifier`、`verdict`、`summary`、`scenarios`、`customerView`、`repro`，以及 raw root 下的**映射规则**；
- 每条规则把 raw 文件匹配（`match`，支持 `*` / `**` / `?`）到场景 artifact：`id`、`kind`、`caption`、`visibility`、可选 `required:false`、可选 `file` 落点模板（`{name}/{base}/{ext}/{index}`，多文件匹配时必须含 `{name}/{base}/{index}`）；
- **覆盖校验 fail-closed**：raw receipt 里的每个文件都必须被某条规则映射，或在 `unmapped` glob 里显式忽略（或显式 `unmappedPolicy: "ignore"`）；否则编译报 `MAP_UNMAPPED_RAW_FILES`；同一个 raw 文件不能被两条规则重复映射（`MAP_RAW_FILE_REUSED`），落点/生成 artifact id 冲突也会拒绝；
- 可选规则 `required:false` 匹配不到文件时跳过；必需规则匹配为空报 `MAP_MATCH_EMPTY`。

映射生命周期（CLI 全部走 `scripts/tide-map-evidence.mjs`）：

```sh
# 0) 先导入 raw（见上一节），再生成 DRAFT 映射（覆盖 raw 清单中的每个文件）
node scripts/tide-map-evidence.mjs   --raw <raw-dir-or-import-receipt.json>   --init-map <tide-worktree>/openspec/changes/<change>/notes/verify-evidence-map.json   [--change <change>] [--title "…"] [--replace]

# 1) 人工编辑映射：确认场景语义、evidenceMode/note、artifact 可见性、customerView，
#    并将 verdict 从 blocked 改为 pass（草稿默认 blocked，无法直接通过 gate）

# 2) 干跑校验（不写 bundle）；省略 --map 时自动读规范路径
node scripts/tide-map-evidence.mjs --raw <raw> --workspace <tide-worktree> --check

# 3) 映射构建 bundle；省略 --map 时自动发现规范路径映射
node scripts/tide-map-evidence.mjs   --raw <raw-dir-or-import-receipt.json>   --workspace <tide-worktree>   [--evidence-root "$FACET_EVIDENCE_DIR"]   [--bundle-id <id>] [--task-id <id>] [--expected-commit <sha>] [--replace]

# 4) 管理读面：列出 worktree 内规范映射的校验状态/规则数/是否已映射 bundle
node scripts/tide-map-evidence.mjs --list-mappings --workspace <tide-worktree>
```

- `--init-map` 生成的 DRAFT：`verdict:"blocked"`、`customerView.visible:false`、`evidenceMode:"mock"` 且带 DRAFT note，所有媒体默认 `visibility:"internal"`；它覆盖全部 raw 文件、可以干跑和试映射，但在人工改成 `verdict:"pass"` 并确认语义前不能通过 gate。
- `--check` 输出编译后的规则解析报告（每条规则匹配到的 raw 文件、生成的 artifact id/落点、ignored 列表），并做结构、覆盖、冲突与客户视图基本校验；失败不落盘。
- 映射文件仍由 verify 侧持有，构建后走 `buildBundleFromSpec` 校验；来源字段 `commit`、`ciRunId`、`branch`、`environment.kind="ci"`、`environment.ci { provider, repository, workflow, event, runId, runUrl, artifactName, headSha, testedSha }` 强制从 raw receipt 钉死，不信任映射文件里的占位值；`changeId` 必须与 raw receipt 及规范路径目录一致。
- 落地与来源证明：
  - gate 目录 `<workspace>/openspec/changes/<change>/notes/verify-evidence/` +（若设置）`<evidence-root>/<bundleId>/`；
  - `import-receipt.json`（`tide-evidence-map-receipt/1`）：含 GitHub 来源、`bundle.sha256`、`mappedArtifacts[{scenarioId,artifactId,bundlePath,rawPath,sha256,bytes}]`、raw receipt/map spec 快照哈希；受管映射还记录 `map.schema`/`map.mappingId`/`map.resolutionSnapshot`/`map.resolutionSha256`；
  - `mapping-spec.json`：原始映射文件快照（受管映射 schema `verify-evidence-map/1`，legacy 显式 spec 为 `verify-evidence-bundle-spec/1`）；
  - `mapping-resolution.json`（仅受管映射）：规则 → 匹配文件 → artifact/落点/raw sha256 的解析结果快照；
  - `verifyEvidenceProvenance()` 在既有校验上追加：受管映射的 `mapping-resolution.json` 必须存在且 sha256 对齐、schema/changeId 正确，且每个 `mappedArtifacts` 的 `rawPath`/`bundlePath` 与解析快照一致；任何一项被改/删/伪造，gate 直接 block，`GET /api/tide/evidence-bundle(s)` 返回 `409 evidence_provenance_failed`（列表跳过该 bundle）。本地手工构建的非 CI bundle（`environment.kind != "ci"` 且无 `ciRunId`）不需要 receipt，行为不变。
  - 映射过期（stale）：映射构建 bundle 后若规范映射文件 `verify-evidence-map.json` 又被修改（或 bundle 缺少 `mapping-spec.json` 快照、解析快照 `mappingId` 与当前映射不一致），看板与 `--list-mappings` 不再显示 `mapped`，而是 `lifecycle: "stale"` 并带 `staleReason`（如 `mapping_changed_after_map`）；重新运行 `tide-map-evidence.mjs --replace` 刷新全部快照后才恢复 `mapped`。
- 兼容显式 spec：仍可 `--map <file.json>` 传入 `verify-evidence-bundle-spec/1`（artifact `src` 相对 raw root），行为与上一版一致；该模式不做 glob 展开和逐文件覆盖校验，作为 legacy/手写精确映射保留。

### 4. 兼容：CI 预构建 bundle（legacy）

旧的耦合流程仍可用：`.github/workflows/e2e-evidence.yml` + `scripts/tide-build-ci-evidence.mjs` 在 CI 里直接构建 `verify-evidence-bundle/1`，再由 `scripts/tide-import-evidence.mjs` 校验 GitHub 来源后导入（检查 `ciRunId`、`environment.kind="ci"`、测试 commit、sha256、客户视图安全；receipt `tide-evidence-import-receipt/1` 同样钉 `bundle.sha256`，落盘到同样的 gate 路径与 evidence root，冲突默认拒绝、幂等复用）。legacy 导入的 bundle 映射后一样受 gate/看板来源校验保护。新接入建议优先使用上面的 raw → map 解耦流程。

## 指标断言证据（`metric-assertion`）

除了 CI 截图/录屏，验收场景也可以直接绑定 FACET 已有指标层（`facet metrics snapshot` / `lib/facet-metrics.js` 的 collectors + `lib/facet-metric-ontology.js`）的数值指标。**不新起巡检会话、不调用 LLM**：周期采集复用已有指标快照，verify 只用确定性规则检查快照、阈值和新鲜度。

### 1) 声明验收场景

在 `openspec/changes/<change>/acceptance.yaml` 里写 `kind: metric-assertion`：

```yaml
scenarios:
  - story: us-tide-verify-evidence-bundle
    scenario: A1
    kind: metric-assertion
    metric: tide.done_cards
    op: gte            # gt | gte | lt | lte | eq | neq；也接受 >= <= = != 等写法
    threshold: 1
    maxAgeSec: 604800  # 可选，默认 7 天；超龄证据按 stale 拒收
    # evidence: openspec/changes/<change>/notes/verify-evidence/metrics/tide.done_cards.json  # 可选，默认路径
```

也可以直接写进 `tasks.yaml` 的 `acceptance[]`（必须带 `id`，用 `<storyId>.<scenarioId>` 可进入故事证据；字段会被 `normalizeCardAcceptance`、run-card 往返与 task-plan 校验保留）。

### 2) 采集并记录证据

```sh
# 默认：现场跑一次确定性 collectors，评估阈值并写证据
node scripts/tide-verify-metric.mjs \
  --change <change-id> --workspace <worktree> \
  --metric tide.done_cards --op gte --threshold 1

# 复用已有 facet-metrics 快照/存储（推荐由周期采集统一产出，巡检不额外起 LLM）
node scripts/tide-verify-metric.mjs --change <change-id> --workspace <worktree> \
  --metric tide.done_cards --op gte --threshold 1 \
  --store ~/.facet/metrics/snapshots.json --json
```

命令退出码：`0` 断言成立且证据有效；`1` 断言不成立（证据仍会写入并标记 `passed:false`，供 gate 解释）；`2` 参数/IO/指标缺失错误。落盘位置：

- `openspec/changes/<change>/notes/verify-evidence/metrics/<metric>.json`：`verify-metric-evidence/1`，含 `metric/value/op/threshold/passed/capturedAt/source/definition/snapshot{file,sha256}`；
- `openspec/changes/<change>/notes/verify-evidence/metrics/<metric>.snapshot.json`：原始 collector 快照字节（被 evidence 的 sha256 钉住）。

### 3) gate 行为（fail-closed）

`metric-assertion` 由 acceptance probe 走 verify ability `metric-assertion` 求值；gate 不重新跑 collector，只校验证据文件：

| 情况 | 结果 |
| --- | --- |
| 证据文件不存在 | `unknown`（`METRIC_EVIDENCE_MISSING`，gate 阻塞） |
| 证据 JSON/schema 非法、`passed` 与数值矛盾、原始快照缺失/sha256 不符、value 与原始快照不一致、`capturedAt` 与快照 `takenAt` 不一致 | `fail`（fail-closed） |
| 证据里的 metric/op/threshold 与验收声明不一致 | `fail`（`METRIC_EVIDENCE_MISMATCH`） |
| 超过 `maxAgeSec` 或时间来自未来 | `fail`（`METRIC_EVIDENCE_STALE` / `METRIC_EVIDENCE_FROM_FUTURE`） |
| 值不满足断言或 `passed:false` | `fail`（`METRIC_ASSERTION_FAILED`） |
| 全部通过 | `pass`，`proof {at, path, metric, value, op, threshold, snapshot}` 进入 acceptance item，并被 `evidenceFromGate()` 绑定为 `<storyId>.<scenarioId>` 证据 |

手工把 `value` 改成阈值以上、或改 `passed:true` 都会被原始快照重算/sha256 校验拒绝；证据过期同样不通过，需要重新采集。

## 验证能力层（verify abilities）

验证证据源统一收口到 `lib/verify-abilities.js` 的 ability 注册表（schema `verify-ability/1`），每个 ability 声明证据契约与确定性求值入口：

| ability | 证据契约 | gate 位置 | 说明 |
| --- | --- | --- | --- |
| `ci-evidence` | `verify-evidence-bundle/1` | 附加 check `verify-evidence-bundle` | commit/provenance/完整性/客户视图规则；输出 `storyEvidence` |
| `ui-evidence` | `verify-evidence-bundle/1` 的客户投影 | 同上（UI 改动规则） | 非 UI 改动返回 `not_applicable`；UI 改动必须有 `customerView.visible=true` 且含客户可见截图/视频 |
| `metric-assertion` | `verify-metric-evidence/1` | check `acceptance` 的 item | 通过注册表执行；不把逻辑写死在 gate 里 |

调用面：`listVerifyAbilities()`、`verifyAbilityById(id)`、`evaluateVerifyAbility(id, input)`；`server/tide-acceptance-probe.js` 的 `metric-assertion` 分支直接经 `evaluateVerifyAbility("metric-assertion", ...)` 执行。新增证据源时登记一个 ability（证据 schema + 求值函数 + 可选 acceptance kind），而不是继续往 gate 加特判。

用户/脚本入口（与 gate 共用同一个 `evaluateVerifyAbility()`，不重复实现规则）：

```sh
facet verify abilities --json
facet verify ability ci-evidence --workspace <worktree> --change <change-id> --head <sha> [--changed-file web/src/App.tsx ...] --json
facet verify ability ui-evidence --bundle <bundle.json> [--changed-file web/src/App.tsx ...] --json
facet verify ability metric-assertion --workspace <worktree> --change <change-id> \
  --metric tide.done_cards --op gte --threshold 1 --json
```

退出码：`0` 为 `pass` 或 `not_applicable`；`1` 为 `fail`/`unknown`（证据缺失、过期、篡改或不匹配）；`2` 为用法错误（未知 ability、缺少参数、bundle 不可读）。

## 边界（当前仍没做的）

- **不把 mock 当线上实测**：`evidenceMode` 只是忠实记录，是否足以支撑结论仍由 Review/验证岗按场景判断。
- **历史卡不追溯**：`--merged` / 非 verify 卡不要求历史 bundle；新 verify 卡从本版起缺 bundle 会 block，旧卡不会被 retro-block。
- **样板包未写入运行中的 3220 看板 evidence root**：样板包先落在仓库 `docs/verify-evidence-bundles/`；运行中的 3220 实例（另一工作树脏树）未重启，独立实例已实测。要在 3220 看到它，需让运行实例的 `FACET_EVIDENCE_DIR` 指向含该 bundle 的目录（或把 bundle 复制到其默认 evidence root）。
- **视频样板仍缺**：schema/HTML/看板已支持 `video`，首份样板包只有截图，未新增真实视频 artifact。

### 5. 看板读面与岗位职责

- **受管映射读面**：`GET /api/tide/evidence-mappings`（Tide 看板 `#/tide?view=mappings`）读取服务端固定工作区（`TIDE_WORKSPACE` / `FACET_WORKSPACE` / 启动 cwd）下所有规范映射，返回 `lifecycle`（`draft` / `unmapped` / `mapped` / `stale` / `invalid` / `missing_resolution`）、`stale`/`staleReason`、`verdict`、`customerVisible`、场景与规则摘要（`match → kind`、可见性、是否必选）、解析统计（raw 文件数、artifact 数、忽略数）与错误列表；不返回绝对路径，也不接受 query 指定任意路径。`stale` 表示映射构建后又被修改（映射快照 `mapping-spec.json` 与当前映射不一致），不得按已映射放行。
- **客户证据读面**：`#/tide?view=evidence`（`/api/tide/evidence-bundles`、`/api/tide/evidence-bundle`）展示客户视图；来源/快照被篡改返回 `409 evidence_provenance_failed`，列表跳过该 bundle。
- **岗位职责**：
  - 验证岗（verifier）：导入 raw → `--init-map` 生成 DRAFT → 人工确认语义/`evidenceMode`/可见性/客户视图并把 `verdict` 改成 `pass` → `--check` → 映射 bundle → `--list-mappings` 确认生命周期为 `mapped`（不是 `stale`）→ `tide-regate` 落 gate；对应岗位 pack 技能 `tide-ci-evidence-mapping`、用户引导技能 `tide-evidence`。
  - 审核岗（reviewer）：只读核对 `verify-evidence-map.json` 与 `verify-evidence/` 下四份文件（bundle / import-receipt / mapping-spec / mapping-resolution），DRAFT、映射无效、缺快照、映射过期（stale）、provenance 对不上、客户视图超出证据（mock 冒充真实）均判 BLOCK。
  - 主理人（steward）：合并前确认 gate 的 `verify-evidence-bundle` pass 且证据链快照完整；缺失/草稿/映射无效/映射过期是 `BLOCKED(no-admit)`，不手改快照；归档保留映射与证据链。

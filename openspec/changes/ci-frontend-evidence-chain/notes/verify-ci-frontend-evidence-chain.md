# 实施验证记录 — ci-frontend-evidence-chain

- 基线：`eff740c090ae7ecc5c793314cde6a1994fb6a4af`
- 工作树：`/Users/chengsishi/finddata/paas-tide-pump-wt`
- 未提交（按调度指令：Tide 在闸后提交白名单文件）

## 改动文件

| 文件 | 改动要点 |
|---|---|
| `.github/workflows/mobile-gates.yml` | 新增 api-backed 视口证据 lane：Playwright chromium 驱动 → 起 `server.js`（`AUTH_MODE=none` + 显式内存 work store，`/api/health` 必须 `{"ok":true}`）→ `serve-spa-static.mjs --api` 代理并校验代理后 `/api/health` 非 HTML 回落 → 对 11 条路径 `--scheme light` 与 `--scheme dark` 两跑，写 `evidence/mobile-audit/ci-<sha>/`（两套 md/json/截图 + `ci-lane.json` 聚合判词），任一退出码非 0 即判红；`upload-artifact@v4` 上传目录 + server/spa 日志（30 天）。 |
| `.github/workflows/app-e2e.yml` | Android 模拟器步骤与 iOS 模拟器步骤显式传 `SOURCE_COMMIT: ${{ github.sha }}` 给 `e2e/mobile-evidence-index.mjs`，注明索引落盘截图/录屏清单与上架材料索引（artifact 目录已覆盖 `store-listing.*`）。 |
| `e2e/mobile-evidence-index.mjs` | 拆成可导出纯函数 + `isEntrypoint` 守卫：新增顶层 `sourceCommit` 与每条截图/录屏的 `sourceCommit`/`scheme`/`language`（flow/id/path 标记推断 + catalog 元数据优先）与录屏 `flowTitle`/`capability`；生成 `store-listing.json` / `store-listing.md`（App Store 审核截图、微信审核截图与描述来源、录屏、本机不可得 limitations）；生成文件不回流 `files[]`。 |
| `scripts/mobile-viewport-gate.mjs` | 报告增 `name` 字段；「复跑」命令补 `--name` 与 `--scheme`，测试命令改为真实存在的 `test/mobile-*.test.mjs`；修棘轮行读取实际字段（`baselineUpdated`/`maxGrowthBytes`）。 |
| `product-blueprints/frontend-solution.yaml` | 未改（story `us-frontend-ci-evidence` 已存在且为契约源）。 |
| `openspec/changes/ci-frontend-evidence-chain/acceptance/ci-frontend-evidence-chain.mjs` | 加强判据：api-backed 代理/健康判据/`ci-<sha>`/`ci-lane.json` 聚合 fail、11 路径精确计数、`scheme`/`language`/store-listing schema、`SOURCE_COMMIT`；负例：缺深色跑判红、缺截图索引判红、缺 sourceCommit 判红；并执行纯函数单测。 |
| `openspec/changes/ci-frontend-evidence-chain/acceptance/mobile-evidence-index.test.mjs` | 新增 `node --test` 纯函数 + CLI 夹具测试（4 条：fileKind / resolveEvidenceMarkers / buildStoreListing+Markdown / CLI 夹具含负例缺截图 exit 1）。 |
| `openspec/changes/ci-frontend-evidence-chain/notes/gap-audit.md` | task 1 缺口核查（含 file:line）。 |
| `openspec/changes/ci-frontend-evidence-chain/tasks.md` | 全部 `- [x]` + 每条验证摘要。 |

## 复跑命令与实测输出

### 1) acceptance（原文跑过）

```bash
node openspec/changes/ci-frontend-evidence-chain/acceptance/ci-frontend-evidence-chain.mjs
```

输出：

```
PASS mobile-gates 深浅双跑 + api-backed + artifact
PASS app-e2e 双端 artifact + 索引字段 + 上架材料索引
PASS 负例：缺深色跑判红
PASS 负例：缺截图索引 / sourceCommit 判红
✔ fileKind classifies screenshots/recordings/artifacts (0.814583ms)
✔ resolveEvidenceMarkers derives scheme + language from flow/id/path and honours metadata (0.582292ms)
✔ buildStoreListing emits App Store + WeChat review sources and honest limitations (0.418ms)
✔ CLI writes sourceCommit / scheme / language index + store listing, and fails on missing screenshot (210.784666ms)
ℹ tests 4
ℹ pass 4
ℹ fail 0
PASS 纯函数单测 node --test
ci-frontend-evidence-chain: ALL PASS
RC=0
```

### 2) 受影响的既有单测

```bash
node --test scripts/test-mobile-checkpoints.mjs scripts/test-mobile-evidence-import.mjs
```

输出：`tests 20 / pass 20 / fail 0`（RC=0）。

```bash
node --test test/mobile-page-state.test.mjs test/mobile-console-verdict.test.mjs test/mobile-viewport-budget-policy.test.mjs test/mobile-dark.test.mjs
```

输出：`tests 62 / pass 62 / fail 0`（RC=0）。

### 3) YAML 语法

```bash
node -e 'const y=require("js-yaml"),fs=require("fs"); for (const f of [".github/workflows/mobile-gates.yml",".github/workflows/app-e2e.yml"]) { y.load(fs.readFileSync(f,"utf8")); console.log("YAML OK", f); }'
```

输出：`YAML OK .github/workflows/mobile-gates.yml` / `YAML OK .github/workflows/app-e2e.yml`。

## 未在本机验证（如实标注）

- 本机 8GB 且调度指令禁止构建：未跑 `npm --prefix web run build`、未跑真实 Playwright 视口两跑（CI 是判事环：`.github/workflows/mobile-gates.yml` 新 lane；需推送后在 GitHub Actions 实跑确认）。
- Android/iOS Maestro 真机/模拟器链路未在本机跑（CI app-e2e 是判事环）。
- `product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence` 的 A1 写「artifact 落 docs/verification」，本 change 按 tasks 落 `evidence/mobile-audit/ci-<sha>/` 并由 artifact 上传；如需蓝图口径同步更新由主理人裁决。

# 缺口核查 — ci-frontend-evidence-chain（task 1）

核查基线：`eff740c09`（本工作树）。只看现有文件，不猜。

## 1. `.github/workflows/mobile-gates.yml`

| 位置 | 现状 | 缺口 |
|---|---|---|
| `mobile-gates.yml:12-24` | 注释写明「为什么 viewport gate 不在 CI 里跑」，把命令抄在注释里，靠人手对本地 release / 生产域名跑 | CI 里没有 api-backed 视口证据 lane；`evidence/mobile-audit/ci-<sha>/` 不存在 |
| `mobile-gates.yml:60-106` | `gates` job 只跑门规则单测、三端对账门、web 构建；`Upload gate evidence`（:100-106）只传 `evidence/mobile-audit/out` | 没有起真后端（`server.js`）+ `serve-spa-static.mjs --api` 的步骤；没有浅色/深色 `--scheme` 两跑；没有深浅任一红即判红的聚合判词 |
| `mobile-gates.yml:58-82` | 依赖安装为 `npm ci --omit=dev --ignore-scripts`（根）+ `npm --prefix web ci --ignore-scripts` | 根 devDependencies 才有 `playwright`（`package.json` devDependencies `@playwright/test`），当前 CI 装法下 `scripts/mobile-viewport-gate.mjs:809` 的动态 `import("playwright")` 无法解析，也没有 `playwright install chromium` 步骤 |
| `mobile-gates.yml:26-49` | 触发路径含 `scripts/mobile-*.mjs` / `scripts/serve-spa-static.mjs` | 未包含本 change 新增的 `e2e/mobile-evidence-index.mjs`（不属本工作流范围，如实记录） |

## 2. `.github/workflows/app-e2e.yml`

| 位置 | 现状 | 缺口 |
|---|---|---|
| `app-e2e.yml:462` / `:465-491` | Android 在模拟器脚本里跑 `node e2e/mobile-evidence-index.mjs /tmp/app-evidence android`，artifact `android-e2e-evidence` 传 `/tmp/app-evidence/`（`retention-days: 30`、`if-no-files-found: ignore`） | 索引里没有 `sourceCommit` 顶层字段，截图/录屏条目无 `scheme`/`language` 标记；无上架材料索引产物 |
| `app-e2e.yml:769` / `:772-777` | iOS 跑 `node e2e/mobile-evidence-index.mjs "$GITHUB_WORKSPACE/ios-art/evidence" ios`，artifact `ios-e2e-evidence` 传 `ios-art/`（30 天） | 同上：索引只有 `run.sha`，无 `sourceCommit` 独立字段、无配色/语言标记、无 App Store / 微信审核的上架材料来源索引 |
| `app-e2e.yml:501` | `ios-nightly` 仍为 `workflow_dispatch` only | 非目标（proposal 明确不改 Maestro 流程语义），本 change 不扩大触发面 |

## 3. `e2e/mobile-evidence-index.mjs`

| 位置 | 现状 | 缺口 |
|---|---|---|
| `:93-121` | `checkpoints` 列表含 `id/flow/path/bytes/sha256` + catalog 的 `capability/title/description/story` | 缺 `sourceCommit`、`scheme`、`language` 字段 |
| `:124-133` | `recordings` 列表含 `id/flow/path/bytes/sha256` | 缺 `sourceCommit`、`scheme`、`language`、`flowTitle`/`capability` |
| `:150-173` | 顶层 index 用 `run.sha`（`GITHUB_SHA`）携带提交号 | 评审按字段检索时没有顶层 `sourceCommit`；无上架材料索引（App Store / 微信审核截图与描述来源） |
| 全文 | 顶层直接执行 CLI（无 `isEntrypoint` 守卫），无导出纯函数 | 无法被 `node --test` 直接断言纯逻辑（路径标记推断、上架索引构造） |

## 4. `scripts/mobile-viewport-gate.mjs` / `scripts/serve-spa-static.mjs`

| 位置 | 现状 | 缺口 |
|---|---|---|
| `mobile-viewport-gate.mjs:1125` | 报告已带 `sourceCommit` 与 `scheme`（:1127） | — |
| `mobile-viewport-gate.mjs:1012` | 截图文件名浅色无后缀、深色带 `-dark-` 前缀 | — |
| `mobile-viewport-gate.mjs:1251-1253` | 报告「复跑」节命令漏 `--scheme`，且引用的 `scripts/test-mobile-viewport-gate.mjs`、`scripts/mobile-viewport-gate-selftest.mjs` 均不存在（`ls` 实测 No such file） | 复跑命令不可照抄复现（浅色命令不能复现深色报告），且引用了不存在的文件 |
| `serve-spa-static.mjs:85-159` | 已支持 `--api` 反代 `/api/*` + WebSocket 升级，并重写 `/api/config` 的 loopback `tideBoardUrl` | 无缺口，CI lane 直接复用 |

## 结论

需要补的只有三处真实缺口：
1. `mobile-gates.yml` 增 api-backed（`node server.js` + `serve-spa-static --api`）的浅色 + 深色两跑 lane、聚合判词、`evidence/mobile-audit/ci-<sha>/` 与 artifact；
2. `e2e/mobile-evidence-index.mjs` 补 `sourceCommit` / `scheme` / `language` 清单字段与上架材料索引（JSON + Markdown），并把纯函数拆出可单测；
3. `scripts/mobile-viewport-gate.mjs` 报告「复跑」命令补 `--scheme` 并指向真实存在的测试文件。

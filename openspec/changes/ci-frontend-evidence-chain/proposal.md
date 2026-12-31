# ci-frontend-evidence-chain — GitHub CI 自动产多端截图/录屏与视口证据链

## 为什么

用户 2026-12-31 明确：「如果要截图的话，直接用 github 的 ci 截图和录屏就行」。

现状事实：
- `.github/workflows/app-e2e.yml` 已有 `android-e2e-evidence`（Maestro flows + `/tmp/app-evidence/` + `e2e/mobile-evidence-index.mjs`）与 `ios-e2e-evidence`（`ios-art/`），但 `ios-nightly` 是 manual dispatch，Android Maestro 在 `schedule`/`dispatch` 触发，且证据仅作 30 天 artifact，不作为可随仓复核的验收判词。
- `.github/workflows/mobile-gates.yml` 注释写明视口门不能在纯静态 CI 跑（`/api` 全回 503，r23 起报错态不算通过），所以 11/11 路由的深浅双跑证据靠人手对本地 release 或生产域名跑，产物落在被 `.git/info/exclude` 排除的本机目录。
- `frontend-solution.yaml#us-frontend-ci-evidence` 要求：每次 push 后 GitHub CI 自动产出多端视口截图与录屏、11/11 路由深浅双跑零违规、证据随仓可查。

## 故事

- story: `product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence`

## 范围

- 新增/扩展 GitHub Actions 证据链：在公开快照 `FindDataTechnology/platform` 上，用 `serve-spa-static.mjs` 指向能回答 `/api` 的真后端（api-backed lane），对 11 条手机路径跑 `mobile-viewport-gate.mjs` 的**浅色 + 深色两跑**，输出 md/json + 截图 artifact。
- 在 `app-e2e.yml` 的证据索引 `e2e/mobile-evidence-index.mjs` 中补截图与录屏清单（含 sourceCommit、flow 名、文件路径、深浅/语言标记），让评审能按索引逐条打开证据。
- 提供由 CI artifact 生成上架材料清单的脚本（App Store / 微信审核用截图与描述来源索引），不再依赖本机设备；本机不可得的状态如实标注。
- acceptance 脚本校验：工作流声明的触发条件、两跑配色、判据命令、证据索引字段，并在夹具上做负例（缺深色跑或缺截图索引即判红）。

## 非目标

- 不上传二进制截图进 git 仓（用 GitHub Actions artifact + 随仓索引/判词）。
- 不引入付费云真机，不改 `app-e2e.yml` 的 Maestro 流程语义。

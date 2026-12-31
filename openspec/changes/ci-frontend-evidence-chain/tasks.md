# tasks — ci-frontend-evidence-chain

- [x] 1. 核查 `app-e2e.yml`、`mobile-gates.yml`、`e2e/mobile-evidence-index.mjs` 与 `scripts/mobile-viewport-gate.mjs` 的现有证据入口，列出缺口（不猜）
  - 验证：逐文件逐行核查并落 `notes/gap-audit.md`（带 file:line 与 `ls` 实测证据）。
- [x] 2. 增 api-backed 视口证据 lane：浅色 + 深色两跑 11 条路径，输出 `evidence/mobile-audit/ci-<sha>/` 的 md/json/截图并上传 artifact；深浅任一跑红即判红
  - 验证：`.github/workflows/mobile-gates.yml` 起真后端 `server.js`（`/api/health` 200 `{"ok":true}`）+ `serve-spa-static.mjs --api` 代理，对 11 条路径跑 `--scheme light` / `--scheme dark` 两跑，写 `ci-lane.json` 聚合判词（任一非 0 即 `exit 1`），`upload-artifact@v4` 上传 `evidence/mobile-audit/ci-${{ github.sha }}` 与日志；`js-yaml` 解析通过。
- [x] 3. `e2e/mobile-evidence-index.mjs` 补截图与录屏清单及 sourceCommit / flow / scheme 字段，附上架材料索引生成
  - 验证：`node --test openspec/changes/ci-frontend-evidence-chain/acceptance/mobile-evidence-index.test.mjs` 4/4 通过（含 CLI 夹具：index.json 每条截图/录屏带 `sourceCommit`/`scheme`/`language`，`store-listing.json` + `store-listing.md` 生成，删一张截图则 exit 1）；`node --test scripts/test-mobile-checkpoints.mjs scripts/test-mobile-evidence-import.mjs` 20/20 通过。
- [x] 4. 写 `openspec/changes/ci-frontend-evidence-chain/acceptance/ci-frontend-evidence-chain.mjs` 并原文跑过（含负例：缺深色跑判红）
  - 验证：`node openspec/changes/ci-frontend-evidence-chain/acceptance/ci-frontend-evidence-chain.mjs` → `ci-frontend-evidence-chain: ALL PASS`（rc=0；含负例：缺深色跑判红、缺截图索引 / sourceCommit 判红）。
- [x] 5. 勾选 tasks.md 全部 `- [x]`，写 `notes/` 验证记录
  - 验证：本文件全部 `[x]`；记录见 `notes/verify-ci-frontend-evidence-chain.md`。

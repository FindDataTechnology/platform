# tasks — ci-frontend-evidence-chain

- [ ] 1. 核查 `app-e2e.yml`、`mobile-gates.yml`、`e2e/mobile-evidence-index.mjs` 与 `scripts/mobile-viewport-gate.mjs` 的现有证据入口，列出缺口（不猜）
- [ ] 2. 增 api-backed 视口证据 lane：浅色 + 深色两跑 11 条路径，输出 `evidence/mobile-audit/ci-<sha>/` 的 md/json/截图并上传 artifact；深浅任一跑红即判红
- [ ] 3. `e2e/mobile-evidence-index.mjs` 补截图与录屏清单及 sourceCommit / flow / scheme 字段，附上架材料索引生成
- [ ] 4. 写 `openspec/changes/ci-frontend-evidence-chain/acceptance/ci-frontend-evidence-chain.mjs` 并原文跑过（含负例：缺深色跑判红）
- [ ] 5. 勾选 tasks.md 全部 `- [x]`，写 `notes/` 验证记录

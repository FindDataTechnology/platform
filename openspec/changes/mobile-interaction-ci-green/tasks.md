# tasks — mobile-interaction-ci-green

- [x] 1. 更新 `scripts/test-pack-workbench-model.mjs` 中 `resolveSelection(null, model)` 的期望为 `{ kind: "home" }`，并补一条负例：把内核 fallback 改回「首个 pack」时该测试必须红（可用临时副本验证，不改产品代码落盘）
  - 验证：`node --test scripts/test-pack-workbench-model.mjs` → 10 tests / 10 pass / 0 fail，exit 0；acceptance 第 3 步把期望换回旧 `{kind:"pack",packId:"p2A",view:{boardId:"ops-overview"}}` 后跑出 `PASS 负例：旧 resolveSelection 期望判红`（跑完还原）。同测试内 `packId:"gone"`、`platform key:"missing"`、`null + noPacks` 走同一 fallback 分支，一并改为 `{ kind: "home" }`。
- [x] 2. 更新 `scripts/test-contract-sections-shared.mjs` 的导入路径断言，使其接受合并后 `./ContractSections` 相对导入与 `@/components/packs/ContractSections` 别名导入两种合法写法，同时仍拒绝把 `AcceptanceSection` 定义搬回 `AgentSpecSheet.tsx`
  - 验证：`node --test scripts/test-contract-sections-shared.mjs` → 4 tests / 4 pass / 0 fail，exit 0；/tmp 最小副本负例：保留 `./ContractSections` 导入 exit 0，删掉 import 后 exit 1（`✖ 详情页从共用模块取，而不是自己实现`）。
- [x] 3. 修 `scripts/test-gateway-assembly.mjs` 的「SPA fallback 必须排除 API 前缀」断言，对齐合并后的真实装配点，保留对真实 API 前缀漏保护的判红能力
  - 验证：`node --test scripts/test-gateway-assembly.mjs` → 2 tests / 2 pass / 0 fail，exit 0；负例复核（基线 fallback 路径 vs 删去 `api\/|` 的变体）→ `baseline: PASS` / `mutant(api prefix removed): FAIL (missing API prefix exclusion)`。
- [x] 4. 清掉 `./node_modules/.bin/biome check . --diagnostic-level=error` 的全部 error（不改产品语义：`work-store.js` 的未用 `exec` 按其余代码口径处理，`probe-gate-receipt-identity.mjs` 两处 `noThenProperty` 显式规避 thenable 误判）
  - 验证：`./node_modules/.bin/biome check . --diagnostic-level=error` → `Checked 7106 files … No fixes applied.`，exit 0（3 errors → 0）；`node --check packages/facet-kernel/src/work-store.js` OK；`node scripts/probe-gate-receipt-identity.mjs` exit 0（三条场景全 pass）。
- [x] 5. 原文跑一遍 acceptance 命令（四条，全部 exit 0），把前后对照记到 `openspec/changes/mobile-interaction-ci-green/notes/ci-green.md`
  - 验证：`node openspec/changes/mobile-interaction-ci-green/acceptance/mobile-interaction-ci-green.mjs` → 4 条 PASS + `PASS 负例：旧 resolveSelection 期望判红` + `mobile-interaction-ci-green: ALL PASS`，exit 0；前后对照与负例记录已写入 `openspec/changes/mobile-interaction-ci-green/notes/ci-green.md`。

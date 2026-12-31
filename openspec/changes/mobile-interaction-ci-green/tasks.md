# tasks — mobile-interaction-ci-green

- [ ] 1. 更新 `scripts/test-pack-workbench-model.mjs` 中 `resolveSelection(null, model)` 的期望为 `{ kind: "home" }`，并补一条负例：把内核 fallback 改回「首个 pack」时该测试必须红（可用临时副本验证，不改产品代码落盘）
- [ ] 2. 更新 `scripts/test-contract-sections-shared.mjs` 的导入路径断言，使其接受合并后 `./ContractSections` 相对导入与 `@/components/packs/ContractSections` 别名导入两种合法写法，同时仍拒绝把 `AcceptanceSection` 定义搬回 `AgentSpecSheet.tsx`
- [ ] 3. 修 `scripts/test-gateway-assembly.mjs` 的「SPA fallback 必须排除 API 前缀」断言，对齐合并后的真实装配点，保留对真实 API 前缀漏保护的判红能力
- [ ] 4. 清掉 `./node_modules/.bin/biome check . --diagnostic-level=error` 的全部 error（不改产品语义：`work-store.js` 的未用 `exec` 按其余代码口径处理，`probe-gate-receipt-identity.mjs` 两处 `noThenProperty` 显式规避 thenable 误判）
- [ ] 5. 原文跑一遍 acceptance 命令（四条，全部 exit 0），把前后对照记到 `openspec/changes/mobile-interaction-ci-green/notes/ci-green.md`

# ci-green — 修复陈旧断言与 biome error（前后对照）

依据：`openspec/changes/mobile-interaction-ci-green/proposal.md` / `tasks.md`。
基线：`013fb95c8a91035a5671c11dac38869e8c92f019`（分支 `tide/mobile-ci-green`）。
所有命令都在本 worktree 根目录跑（`node` v26.13.0）。

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `scripts/test-pack-workbench-model.mjs` | `resolveSelection(null, model)` 及同测试内其余「未知目标走到旧 fallback」的期望改为 `{ kind: "home" }`：`packId:"gone"`、`platform key:"missing"`、`null + noPacks`（同一 fallback 分支） |
| `scripts/test-contract-sections-shared.mjs` | 导入断言同时接受 `./ContractSections`（合并后符号链接布局的真实写法）与 `@/components/packs/ContractSections`；并保留/增添「定义不得搬回 AgentSpecSheet.tsx」的负向断言 |
| `scripts/test-gateway-assembly.mjs` | SPA fallback 查找从「第一个 `/^\/` 前缀路由」改为「带负向前瞻 `(?!` 的 GET 路由」（避免误中先注册的 `/^\/login\/?$/`）；保留 `(?!api\/` 文本断言并补行为断言：`/api/packs` 不得匹配 fallback、`/dashboards` 必须匹配 |
| `packages/facet-kernel/src/work-store.js` | 删掉未被调用的局部 `exec` helper（`noUnusedVariables`），无行为变化 |
| `scripts/probe-gate-receipt-identity.mjs` | 两处 BDD 场景字面量的 `then` 字段按仓内既有口径拆行并加 `// biome-ignore lint/suspicious/noThenProperty: …` 显式注释（不改变场景数据） |

未改产品语义；未 skip、未加豁免、未删断言；未 commit。

## 修复前（HEAD 013fb95c8）

```text
$ node --test scripts/test-pack-workbench-model.mjs
✖ resolveSelection degrades unknown targets instead of blanking
  actual: { kind: 'home' }  expected: { kind: 'pack', packId: 'p2A', view: { boardId: 'ops-overview' } }
ℹ tests 10 / pass 9 / fail 1

$ node --test scripts/test-contract-sections-shared.mjs
✖ 详情页从共用模块取，而不是自己实现
  AgentSpecSheet 必须从 ContractSections import AcceptanceSection (实际导入为 "./ContractSections")
ℹ tests 4 / pass 3 / fail 1

$ node --test scripts/test-gateway-assembly.mjs
✖ gateway assembly smoke: the full route surface assembles in test mode …
  AssertionError: the SPA fallback must exclude the API prefixes (line 261)
ℹ tests 2 / pass 1 / fail 1

$ ./node_modules/.bin/biome check . --diagnostic-level=error
packages/facet-kernel/src/work-store.js:768:9 lint/correctness/noUnusedVariables  (exec unused)
scripts/probe-gate-receipt-identity.mjs:80:122 lint/suspicious/noThenProperty
scripts/probe-gate-receipt-identity.mjs:175:134 lint/suspicious/noThenProperty
Found 3 errors.
```

## 修复后

```text
$ node --test scripts/test-pack-workbench-model.mjs
ℹ tests 10 / pass 10 / fail 0   (exit 0)

$ node --test scripts/test-contract-sections-shared.mjs
ℹ tests 4 / pass 4 / fail 0   (exit 0)

$ node --test scripts/test-gateway-assembly.mjs
ℹ tests 2 / pass 2 / fail 0   (exit 0)

$ ./node_modules/.bin/biome check . --diagnostic-level=error
Checked 7106 files in 7s. No fixes applied.   (exit 0)

$ node openspec/changes/mobile-interaction-ci-green/acceptance/mobile-interaction-ci-green.mjs
PASS scripts/test-pack-workbench-model.mjs
PASS scripts/test-contract-sections-shared.mjs
PASS scripts/test-gateway-assembly.mjs
PASS biome --diagnostic-level=error
PASS 负例：旧 resolveSelection 期望判红
mobile-interaction-ci-green: ALL PASS   (exit 0)

$ node --check packages/facet-kernel/src/work-store.js
OK (exit 0)

$ node scripts/probe-gate-receipt-identity.mjs
pass us-vs-gate-receipt-identity.acc-us-vs-gate-receipt-identity-1
pass us-vs-gate-receipt-identity.acc-us-vs-gate-receipt-identity-2
pass us-vs-gate-receipt-identity.acc-us-vs-gate-receipt-identity-3   (exit 0)
```

## 负例自证（不改产品代码落盘）

1. **resolveSelection 旧期望判红**：acceptance 脚本第 3 步自动把 `resolveSelection(null, model)` 的断言换回旧值 `{ kind:"pack", packId:"p2A", view:{ boardId:"ops-overview" } }` 并运行该测试，断言它必须失败，输出 `PASS 负例：旧 resolveSelection 期望判红`（跑完还原原文）。
2. **ContractSections 导入被移除判红**：在 /tmp 造最小副本（`scripts/test-contract-sections-shared.mjs` + `web/src/components/packs/{AgentSpecSheet,ContractSections}.tsx`）：
   - 有 `import { AcceptanceSection, MonitoringSection } from "./ContractSections"` → `node --test` exit 0（4/4 pass）
   - 删掉该 import → `node --test` exit 1，`✖ 详情页从共用模块取，而不是自己实现`（pass 3 / fail 1）
3. **SPA fallback 漏掉 API 前缀判红**：从网关装配产物（`GATEWAY_ASSEMBLY_CHILD=1 node scripts/test-gateway-assembly.mjs` 打印的 route registry）取 fallback 路径，用与测试相同的判据复核：
   - 基线（路径含 `(?!api\/`，`/api/packs` 不匹配、`/dashboards` 匹配）→ `baseline: PASS`
   - 变体（从 lookahead 删去 `api\/|`）→ `mutant(api prefix removed): FAIL (missing API prefix exclusion)`

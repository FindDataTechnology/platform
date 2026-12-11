# Proposal

## Why

「底座归谦面」在结构上已定（`substrate-kernel` 五路由、`kernel-host-consumption` 唯一实现归属），但机检链有三个缺口让这条定位停留在声明层：①内核 `economic` 路由在宿主侧是 `own-implementation`（`lib/credential-resolve.js` 自持，`packages/facet-kernel/source-of-truth.json` 明载，consumers 为空）——五路由中唯一没有真正被宿主消费的一条；②`scripts/check-kernel-consumption.mjs`（逐路由验消费形态的闸）存在且有测试，但**不在任何 CI workflow 里**，`ci.yml` 只接了 `check-substrate-kernel.mjs` 与 `check-substrate-kernel-routes.mjs`，两者只验「有某处 import 内核」，不验逐路由归属——闸做对了但没有读者，正是「闸绿没触达判定环」的形态；③`fd-infra-deploy/tools/execution-module-attribution.json`（88 个纯模块归属台账）仍是 2026-11-06 派生，`undecided` 58 条，其中 `lib/rhythm.js` 等已被 `facet-work-route` 9.1 要求改判，台账与在途 work 路由收口不同步。

## What Changes

- **economic 路由宿主化（不重写）**：把 `lib/credential-resolve.js` 的级联包成内核 `createEconomicRoute({provider})` 的 provider 实现（`resolve(request)` 返回 `{model, provider, credential}`、`meter(usage, scope)` 委托现有计量），宿主消费点 import 内核 `economic.js` 并注入 provider；`source-of-truth.json` 的 economic 条目从 `own-implementation` 翻为 `local-source`。credential-resolve 本身不删——它是 provider 的实现体，不是第二份路由。
- **消费闸接 CI**：`check-kernel-consumption.mjs` 在 `ci.yml` 对真树跑（不只 fixture 测试）；红则阻断发布门（与 `check-substrate-kernel.mjs` 同阶段）。
- **台账收口一轮**：`execution-module-attribution.json` 重新派生（`derive_pure_modules.py`），并按判据清掉与本轮相关的 `undecided`：`lib/rhythm.js` → `kernel`（facet-work-route 9.1 已点名）、settings/config 族与 credential 族的归类补齐理由；核查闸 `check_execution_module_attribution.py` 进日频卫生链后仍绿。剩余 undecided 以「分类批次」留后续 change，不在本变更一次清空。
- **规格同步**：工作区 `openspec/specs/substrate-kernel` / `kernel-host-consumption` 的「四路由」措辞随五路由在途 change（`facet-work-route`）归档一并更新——本 change 只补 economic 消费形态与消费闸的 requirement，不重复五路由定义。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `kernel-host-consumption`: economic 路由的消费形态从 `own-implementation` 变为 `local-source`（provider 注入形态）；新增「消费闸 MUST 在 CI 对真树执行，fixture 测试不构成判据」的要求。

## Impact

- 代码：`paas/lib/credential-resolve.js`（加内核 provider 适配壳，原有导出保持）、`paas` 的消费点文件（economic route import）、`paas/packages/facet-kernel/source-of-truth.json`（economic 条目）、`paas/.github/workflows/ci.yml`（接 `check-kernel-consumption.mjs`）。
- 台账/闸（工作区根）：`fd-infra-deploy/tools/execution-module-attribution.json`（重派生 + 本轮归类）、`scripts/fd_hygiene_check.sh` 第 ㉒ 项（归属闸）若无读者则接上。
- 验收：`node scripts/check-kernel-consumption.mjs` 对真树退出 0（五路由全非 own-implementation）；CI run 含该步且绿；`check_execution_module_attribution.py` 绿；economic 解析在既有凭证级联测试上逐 fixture 等价（tool>server>user>none）。

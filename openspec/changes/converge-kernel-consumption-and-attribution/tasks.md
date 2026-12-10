# Tasks

## 1. economic 路由宿主化

- [ ] 1.1 新建 `paas/lib/kernel-economic-provider.js`：import 内核 `packages/facet-kernel/src/economic.js`，把 `lib/credential-resolve.js` 的级联包成 `{resolve, meter}` provider — 验证：既有凭证级联测试对同一 fixture 结论等价（tool>server>user>none）
- [ ] 1.2 宿主消费点注入该 provider（`createEconomicRoute({provider})`）— 验证：LLM/MCP 两条车道解析行为不变
- [ ] 1.3 `packages/facet-kernel/source-of-truth.json` economic 条目：`impl` 改指内核文件、consumers 加适配模块、`form: local-source` — 验证：`node scripts/check-kernel-consumption.mjs` 退出 0

## 2. 消费闸接 CI

- [ ] 2.1 `paas/.github/workflows/ci.yml` 在内核检查同阶段加 `node scripts/check-kernel-consumption.mjs` — 验证：故意把一条路由改回 own-implementation 时 CI 红（可逆实验）
- [ ] 2.2 `check-substrate-kernel.mjs` 的消费判据与 `check-kernel-consumption.mjs` 去重对齐（前者保留"有消费者"粗判，后者保留逐路由细判）— 验证：两脚本同时绿且职责在头注写明

## 3. 归属台账收口

- [ ] 3.1 重派生 `execution-module-attribution.json`（`derive_pure_modules.py`），diff 出新增/移出模块 — 验证：派生可重复、结果稳定
- [ ] 3.2 `lib/rhythm.js` → `kernel`（引 facet-work-route 9.1）；本轮涉及的 credential/settings/config 族补归类与理由 — 验证：`check_execution_module_attribution.py` 绿
- [ ] 3.3 核实卫生链第 ㉒ 项（归属闸）有真扫描读者；无则接上 — 验证：`./scripts/fd_hygiene_check.sh --only ㉒` 真跑出结论而非仅 --self-test

## 4. 收口

- [ ] 4.1 工作区 openspec：`substrate-kernel`/`kernel-host-consumption` 的「四路由」措辞随 `facet-work-route` 归档更新（本 change 不重复）— 验证：归档后 spec 不再出现「四路由」
- [ ] 4.2 `openspec validate converge-kernel-consumption-and-attribution --strict` — 验证：通过
- [ ] 4.3 CI 全绿 — 验证：公开仓 CI run

# BLOCKED — bl-facet-market-boundary--1.1（第 3 轮，2026-12-15）

## 事实

1. **交付已在基线内**：`packages/facet-market/{package.json,src/*}` 与 `gateway/{packs,market}.js`
   的搬迁在基线提交 `359532180`…`577de3233`（含于基线 `470137408`），工作树对基线 0 diff。
2. **验收判据真绿**（本轮复跑）：
   ```
   node --test packages/facet-market/src/packs.test.mjs packages/facet-market/src/market.test.mjs
   → tests 22, pass 22, fail 0
   ```
3. **白名单 7 文件无任何真实缺口**：`package.json` 已带 `scripts.test`（facets-market/package.json:19-21）、
   exports map 齐全；两个 gateway shim 是薄 re-export 且被钉测逐名相等覆盖；
   测试含 route inventory 钉测。本卡语义是「原样搬迁、行为零改动」——再改任何白名单文件只能是为提交而提交的假 diff，
   且有击穿钉测的风险。历轮记忆一致结论：勿造 diff。

## 唯一已知缺口（白名单外）

`packages/facet-market/src` 的测试不在 CI 单元车道：
`scripts/unit-shard.mjs::UNIT_DIRS`（:51-89）只收 `packages/chat-kit/test` 与 `packages/facet-kernel/src`，
无 `packages/facet-market/src`；`scripts/test-unit-shard-coverage.mjs` 因 `packages/` 整目录豁免而假绿。

## 解除条件

- 调度岗/主理人按「已交付、gate 已过」关闭本卡（判据命令 rc=0 即本卡 gate）；或
- 新开一张卡修 `scripts/unit-shard.mjs::UNIT_DIRS`（登记 `packages/facet-market/src` 进车道），
  该文件在本卡白名单外，禁止越界；或
- 若调度岗认为白名单内仍有活，请把具体缺口写进派单——当前派单的「diff vs 基线」交付信号
  在交付已在基线的前提下结构性不可能移动。

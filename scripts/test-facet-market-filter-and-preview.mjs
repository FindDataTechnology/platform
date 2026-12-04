// ── 市场筛选复位 / 可见计数 / 门厅缩略覆盖（fix-facet-market-filter-and-preview 3.1）──
//
//   node --test scripts/test-facet-market-filter-and-preview.mjs
//
// 本仓没有 React 组件测试运行器；把三处判定抽成纯函数后用 node 内置测试器
// 直接验证，不引入 jsdom/harness。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  EMPTY_MARKET_FILTERS,
  filterVisiblePacks,
} from "../web/src/components/packs/market-filter.ts";
import {
  ENTRY_PREVIEW_COUNT,
  ENTRY_PREVIEW_SPECIES,
  mixPreview,
} from "../facet/web/src/catalog-preview.ts";

// 最小卡片形状：只带筛选判据用到的键。
const pack = (id, { agentCount, official } = {}) => ({ id, agentCount, official });

test("清除筛选复位后的状态全空（输入、URL、列表同一份常量）", () => {
  assert.deepEqual(EMPTY_MARKET_FILTERS, {
    search: "",
    category: "",
    domain: "",
    unlined: false,
    official: false,
    size: "",
  });
});

test("可见计数：官方筛选后 shown 等于可见卡数，不是服务端总数", () => {
  const packs = [
    pack("a", { agentCount: 1, official: true }),
    pack("b", { agentCount: 2, official: false }),
    pack("c", { agentCount: 3, official: true }),
    pack("d", { agentCount: 4, official: false }),
  ];
  const visible = filterVisiblePacks(packs, { min: 0, max: Number.POSITIVE_INFINITY, officialOnly: true });
  assert.equal(visible.length, 2, "官方筛选后 4 张里只剩 2 张");
  assert.ok(visible.length <= packs.length, "可见数不得超过服务端返回数");
  assert.deepEqual(visible.map((p) => p.id), ["a", "c"]);
});

test("可见计数：规模筛选叠加且缺失 agentCount 的行原样放行", () => {
  const packs = [
    pack("one", { agentCount: 1 }),
    pack("two", { agentCount: 2 }),
    pack("three", { agentCount: 3 }),
    pack("four", { agentCount: 4 }),
    pack("legacy", {}), // 旧服务端：无 agentCount，不能因升级时序消失
  ];
  const visible = filterVisiblePacks(packs, { min: 2, max: 3, officialOnly: false });
  assert.deepEqual(visible.map((p) => p.id), ["two", "three", "legacy"]);
});

test("mixPreview：轮转起点让固定 3 条覆盖到 facade / data-anchor", () => {
  const preview = Object.fromEntries(
    ENTRY_PREVIEW_SPECIES.map((s) => [s, [{ id: `${s}-1` }]]),
  );
  const seen = new Set();
  for (let offset = 0; offset < ENTRY_PREVIEW_SPECIES.length; offset += 1) {
    const mixed = mixPreview(preview, ENTRY_PREVIEW_COUNT, offset);
    assert.equal(mixed.length, ENTRY_PREVIEW_COUNT, "固定 3 条，不随库存增长");
    for (const m of mixed) seen.add(m.species);
  }
  assert.ok(seen.has("facade"), "facade 必须有机会出现");
  assert.ok(seen.has("data-anchor"), "data-anchor 必须有机会出现");
  assert.equal(seen.size, ENTRY_PREVIEW_SPECIES.length, "每个物种都覆盖到");
});

test("mixPreview：official-data 键映射为 data-anchor", () => {
  const mixed = mixPreview({ "official-data": [{ id: "anchor-1" }] }, 3, 0);
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].species, "data-anchor");
  assert.equal(mixed[0].row.id, "anchor-1");
});

test("mixPreview：空的物种跳过，null 预览返回空，绝不补占位", () => {
  assert.deepEqual(mixPreview(null, 3, 0), []);
  const mixed = mixPreview({ pack: [{ id: "p" }], facade: [], mcp: [{ id: "m" }] }, 3, 0);
  assert.deepEqual(mixed.map((m) => m.species), ["pack", "mcp"]);
});

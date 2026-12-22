// Facet opener PG 解析与 schema 映射契约（平台内嵌回退路径）。
//
// 覆盖：
//   * facetPgUrl 来源优先级：显式 FACET_PG_* → 平台 PLATFORM_PG_URI 回退；
//   * 测试护栏 / 止血阀压过；
//   * platformFacetSchema：cell 落 `cell_<id>_<suffix>`，全局 host packs 按旧拆桶
//     `main_cells_packs` / `main_packs`，其余 kind 走全局 schema。

import { test } from "node:test";
import assert from "node:assert/strict";
import { facetPgUrl, platformFacetSchema } from "../lib/facet-pg-store.js";

const PLATFORM = "postgresql://platform:pw@127.0.0.1:5432/platform";
const FACET = "postgresql://facet:pw@127.0.0.1:5432/facet";

test("facetPgUrl 显式 FACET_PG_URI 优先于平台回退", () => {
  const env = { FACET_PG_URI: FACET, PLATFORM_PG_URI: PLATFORM };
  assert.equal(facetPgUrl(env), FACET);
});

test("facetPgUrl 仅 PLATFORM_PG_URI 时回退到平台 PG", () => {
  const env = { PLATFORM_PG_URI: PLATFORM };
  assert.equal(facetPgUrl(env), PLATFORM);
});

test("facetPgUrl 两侧都未配置时返回 null", () => {
  assert.equal(facetPgUrl({}), null);
});

test("facetPgUrl 测试护栏下默认不连 PG", () => {
  const env = { PLATFORM_PG_URI: PLATFORM, NODE_TEST_CONTEXT: "1" };
  assert.equal(facetPgUrl(env), null);
});

test("facetPgUrl 显式 sqlite 止血阀压过平台回退", () => {
  const env = { PLATFORM_PG_URI: PLATFORM, FACET_STORE_BACKEND: "sqlite" };
  assert.equal(facetPgUrl(env), null);
});

test("packs cell 落 cell_<id>_packs", () => {
  const env = { CELL_ID: "abc123" };
  assert.equal(platformFacetSchema("packs", "/data/cells/abc123/data/data/packs.db", env), "cell_abc123_packs");
});

test("packs 全局 cells/packs.db 落 main_cells_packs", () => {
  assert.equal(platformFacetSchema("packs", "/data/cells/packs.db", {}), "main_cells_packs");
});

test("packs 全局 data/packs.db 落 main_packs", () => {
  assert.equal(platformFacetSchema("packs", "/data/data/packs.db", {}), "main_packs");
});

test("fleets cell 落 cell_<id>_fleets，全局落 fleets", () => {
  assert.equal(platformFacetSchema("fleets", "/data/fleets.db", { CELL_ID: "xyz" }), "cell_xyz_fleets");
  assert.equal(platformFacetSchema("fleets", "/data/fleets.db", {}), "fleets");
});

// ── Surface spec validator (flexible-surface-composition 2.1/2.2) ───────────
// node --test lib/surface-spec.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import { validateSurfaceSpec, assertSurfaceSpec, resolveEffectiveSurface, SURFACE_AUDIENCES, SURFACE_MUTABILITY } from "./surface-spec.js";
import { derivePillars } from "./pack-pillars.js";

const SPEC = {
  id: "team-dashboard",
  audience: "human",
  items: ["federated:packA:block:kpi", { id: "federated:packB:mcp:tools", kind: "mcp", source: "packB" }],
  layout: [{ block: "kpi", params: { window: "7d" } }, { block: "decisions" }],
  mutability: "owner-only",
  authored_by: "ai",
  version: 1,
};

test("合法 surface 通过，跨 pack item 不被单一 pack 束缚", () => {
  assert.deepEqual(validateSurfaceSpec(SPEC), []);
  assert.equal(assertSurfaceSpec(SPEC), SPEC);
  assert.deepEqual(SURFACE_AUDIENCES, ["human", "ai"]);
  assert.deepEqual([...SURFACE_MUTABILITY], ["locked", "forkable", "editable", "owner-only"]);
});

test("六必填字段缺一被指名", () => {
  for (const key of ["id", "audience", "items", "layout", "mutability", "authored_by", "version"]) {
    const { [key]: _drop, ...rest } = SPEC;
    const errors = validateSurfaceSpec(rest);
    assert.ok(errors.some((e) => e.entry === `surface.${key}`), `缺 ${key} 应被指名: ${JSON.stringify(errors)}`);
  }
});

test("audience / authored_by / mutability 闭集", () => {
  for (const [key, bad] of [["audience", "robot"], ["authored_by", "ghost"], ["mutability", "wild"]]) {
    const errors = validateSurfaceSpec({ ...SPEC, [key]: bad });
    assert.ok(errors.some((e) => e.entry === `surface.${key}`), `${key}=${bad} 必须被拒`);
  }
});

test("layout[].block 必须是已注册块 id", () => {
  const errors = validateSurfaceSpec({ ...SPEC, layout: [{ block: "sales-funnel" }] });
  assert.ok(errors.some((e) => e.entry === "surface.layout[0].block" && /not a registered/.test(e.error)), JSON.stringify(errors));
});

test("layout[].params 复用 console 的参数白名单", () => {
  const errors = validateSurfaceSpec({ ...SPEC, layout: [{ block: "team", params: { limit: 3 } }] });
  assert.ok(errors.some((e) => /unknown key 'limit'/.test(e.error)), JSON.stringify(errors));
});

test("携带 url / endpoint / query 在任意层级被拒并指名路径", () => {
  for (const [patch, path] of [
    [{ layout: [{ block: "kpi", params: { url: "http://x" } }] }, "surface.layout[0].params.url"],
    [{ layout: [{ block: "kpi", params: { nested: { endpoint: "/x" } } }] }, "surface.layout[0].params.nested.endpoint"],
    [{ items: [{ id: "federated:x", query: "select 1" }] }, "surface.items[0].query"],
  ]) {
    const errors = validateSurfaceSpec({ ...SPEC, ...patch });
    assert.ok(errors.some((e) => e.entry === path && /data-access key/.test(e.error)), `${path} 必须被拒: ${JSON.stringify(errors)}`);
  }
});

test("item ref 形状：裸 federated id 或 {id,kind?,source?}，其余拒", () => {
  assert.deepEqual(validateSurfaceSpec({ ...SPEC, items: ["ok:ref"] }), []);
  assert.ok(validateSurfaceSpec({ ...SPEC, items: [123] }).some((e) => e.entry === "surface.items[0]"));
  assert.ok(validateSurfaceSpec({ ...SPEC, items: [{ id: "x", bogus: 1 }] }).some((e) => e.entry === "surface.items[0].bogus"));
});

test("无 override 时读面逐字节沿用 deriveDashboard，且默认标记存在", () => {
  const manifest = { console: { blocks: [{ block: "team" }] } };
  const r = resolveEffectiveSurface(manifest);
  assert.equal(r.state, "default");
  assert.equal(JSON.stringify(r.dashboard), JSON.stringify(derivePillars(manifest).dashboard));
  assert.equal(r.dashboard.defaultSurfaceSpec, true);
  assert.equal(Object.keys(r.dashboard).includes("defaultSurfaceSpec"), false, "标记必须不可枚举");
});

test("有 override 时读面标注「已覆盖」并呈现覆盖后的 surface", () => {
  const r = resolveEffectiveSurface({ console: { blocks: [{ block: "team" }] } }, SPEC);
  assert.equal(r.state, "overridden");
  assert.equal(r.surface, SPEC);
  assert.equal(r.surface.items.length, 2);
});

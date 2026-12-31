import test from "node:test";
import assert from "node:assert/strict";

import {
  SURFACE_KINDS,
  WIDGET_KINDS,
  normalizeSurfaceSpec,
  specDigest,
  surfaceAbilities,
  surfaceWidgets,
  validateSurfaceSpec,
} from "../src/surface/spec.mjs";

const baseSpec = {
  id: "domain-workbench:wealth",
  kind: "workbench",
  title: "财富管理 · 组合总览",
  subtitle: "数据来自 ability 出口，页面里没有手写查询",
  kpis: [{ label: "AUM", value: "74 万", sparkline: [61, 64, 70, 74] }],
  actions: [{ id: "recompute", label: "重算", ability: "wealth.portfolio", op: "recompute" }],
  widgets: [
    {
      id: "trend",
      kind: "chart",
      title: "AUM 趋势",
      source: { ability: "wealth.portfolio", op: "series", params: { metric: "aum" } },
      chart: { type: "line", categories: ["1月", "2月"], series: [{ name: "AUM", data: [61, 74] }] },
    },
    {
      id: "holdings",
      kind: "table",
      title: "持仓",
      source: { ability: "wealth.holdings", op: "list" },
      columns: [{ key: "name", header: "标的" }, { key: "weight", header: "权重", align: "right" }],
      rows: [{ id: "x", name: "现金", weight: "42%" }],
      rowKey: "id",
    },
    { id: "note", kind: "text", text: "口径：当月最后一个交易日。" },
  ],
};

test("a well-formed spec validates and normalises", () => {
  assert.equal(validateSurfaceSpec(baseSpec).ok, true);
  assert.deepEqual(SURFACE_KINDS, ["workbench", "dashboard", "entry", "detail"]);
  assert.deepEqual(WIDGET_KINDS, ["chart", "table", "text"]);
  assert.equal(normalizeSurfaceSpec(baseSpec).id, baseSpec.id);
});

test("WIDGET_NO_ABILITY: a data widget without an ability outlet is rejected", () => {
  const spec = structuredClone(baseSpec);
  delete spec.widgets[0].source;
  const result = validateSurfaceSpec(spec);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "WIDGET_NO_ABILITY");
  assert.equal(result.errors[0].path, "widgets[0].source");
  assert.throws(() => normalizeSurfaceSpec(spec), (error) => {
    assert.equal(error.code, "WIDGET_NO_ABILITY");
    return true;
  });
});

test("ABILITY_NOT_IN_CATALOG: binding to an unregistered ability fails at render", () => {
  const result = validateSurfaceSpec(baseSpec, { abilities: ["wealth.portfolio"] });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].code, "ABILITY_NOT_IN_CATALOG");
  assert.match(result.errors[0].message, /wealth\.holdings/);
  /* The same spec is fine once the ability is registered. */
  assert.equal(validateSurfaceSpec(baseSpec, { abilities: ["wealth.portfolio", "wealth.holdings"] }).ok, true);
});

test("every problem is reported once, with a path — not one per reload", () => {
  const spec = {
    id: "",
    kind: "zoo",
    title: "",
    widgets: [
      { id: "a", kind: "chart", chart: {} },
      { id: "a", kind: "table", columns: [], rows: [] },
      { id: "c", kind: "hologram" },
    ],
  };
  const result = validateSurfaceSpec(spec);
  const codes = result.errors.map((error) => error.code);
  assert.deepEqual(codes, [
    "SPEC_FIELD_MISSING",
    "SPEC_FIELD_MISSING",
    "SURFACE_KIND_UNKNOWN",
    "WIDGET_NO_ABILITY",
    "WIDGET_ID_DUPLICATE",
    "WIDGET_NO_ABILITY",
    "COLUMNS_MISSING",
    "SPEC_FIELD_MISSING",
    "WIDGET_KIND_UNKNOWN",
  ]);
  assert.deepEqual(
    result.errors.map((error) => error.path),
    ["id", "title", "kind", "widgets[0].source", "widgets[1].id", "widgets[1].source", "widgets[1].columns", "widgets[1].rowKey", "widgets[2].kind"]
  );
});

test("specDigest is stable across key order, and changes when the spec does", () => {
  const reordered = {
    widgets: baseSpec.widgets,
    title: baseSpec.title,
    subtitle: baseSpec.subtitle,
    kpis: baseSpec.kpis,
    actions: baseSpec.actions,
    kind: baseSpec.kind,
    id: baseSpec.id,
  };
  assert.equal(specDigest(reordered), specDigest(baseSpec));
  assert.match(specDigest(baseSpec), /^spec_[0-9a-f]{8}$/);

  const changed = structuredClone(baseSpec);
  changed.widgets[0].chart.series[0].data = [61, 75];
  assert.notEqual(specDigest(changed), specDigest(baseSpec));
});

test("surfaceAbilities lists what the surface touches, for authorisation", () => {
  assert.deepEqual(surfaceAbilities(baseSpec), ["wealth.holdings", "wealth.portfolio"]);
});

test("surfaceWidgets maps to DashboardGrid layout without inventing fields", () => {
  const [trend, holdings, note] = surfaceWidgets(baseSpec);
  assert.equal(trend.id, "trend");
  assert.equal(trend.colSpan, 2, "data widgets default to two columns");
  assert.equal(trend.title, "AUM 趋势");
  assert.equal(trend.testId, "surface-widget-trend");
  assert.equal(holdings.id, "holdings");
  assert.equal(note.colSpan, 1, "prose spans a single column");
  assert.equal(note.title, undefined, "a prose widget without a title renders no header, never the id");
});

test("an untitled data widget still names itself", () => {
  const [positions] = surfaceWidgets({ widgets: [{ id: "positions", kind: "table" }] });
  assert.equal(positions.title, "positions");
});

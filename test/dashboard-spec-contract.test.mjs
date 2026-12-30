// Dashboard render contract — the entry must say how it renders, and a spec must
// be checkable. These tests are the negative controls the migration depends on:
// a chart widget with no ability binding is refused, so a "migrated" board that
// only renamed its HTML cannot slip through as spec-driven.

import assert from "node:assert/strict";
import test from "node:test";

import { dashboardSpecReport, specFields } from "../lib/dashboard-spec.js";

const chartWidget = (overrides = {}) => ({
  id: "aum",
  kind: "chart",
  title: "AUM",
  chart: { type: "line", categories: ["1月"], series: [{ name: "AUM", data: [1] }] },
  source: { ability: "wealth.portfolio", op: "series" },
  ...overrides,
});

const spec = (overrides = {}) => ({
  id: "domain-workbench:wealth",
  kind: "dashboard",
  title: "财富管理 · 组合总览",
  kpis: [{ label: "AUM", value: "74 万" }],
  widgets: [chartWidget()],
  ...overrides,
});

test("a validated spec gets a digest and renderMode spec", () => {
  const fields = specFields({ id: "wealth", spec: spec() });
  assert.equal(fields.renderMode, "spec");
  assert.equal(fields.legacy, false);
  assert.match(fields.specDigest, /^spec_[0-9a-f]{8}$/);
  assert.deepEqual(fields.surfaceAbilities, ["wealth.portfolio"]);
  assert.deepEqual(fields.specErrors, []);
});

test("the digest ignores key order, so a reformatted declaration stays equal", () => {
  const a = specFields({ spec: spec() }).specDigest;
  const shuffled = {
    widgets: [chartWidget()],
    title: "财富管理 · 组合总览",
    kpis: [{ value: "74 万", label: "AUM" }],
    kind: "dashboard",
    id: "domain-workbench:wealth",
  };
  assert.equal(specFields({ spec: shuffled }).specDigest, a);
});

test("a data widget without an ability binding is refused, not rendered", () => {
  const broken = spec({ widgets: [{ ...chartWidget(), source: undefined }] });
  const fields = specFields({ spec: broken });
  assert.equal(fields.renderMode, "href");
  assert.equal(fields.specDigest, null);
  assert.ok(fields.specErrors.some((error) => error.code === "WIDGET_NO_ABILITY"));
});

test("an ability outside the catalog is refused when the catalog is supplied", () => {
  const fields = specFields({ spec: spec() }, { abilities: ["other.ability"] });
  assert.equal(fields.renderMode, "href");
  assert.ok(fields.specErrors.some((error) => error.code === "ABILITY_NOT_IN_CATALOG"));
});

test("no spec is legacy, never a silent success", () => {
  const fields = specFields({ id: "observability", href: "/observability.html" });
  assert.equal(fields.renderMode, "href");
  assert.equal(fields.legacy, true);
  assert.equal(fields.specDigest, null);
});

test("the report separates spec boards from the legacy backlog", () => {
  const entries = [
    { key: "builtin:wealth", ...specFields({ spec: spec() }) },
    { key: "builtin:observability", ...specFields({ href: "/observability.html" }) },
  ];
  const report = dashboardSpecReport(entries);
  assert.equal(report.total, 2);
  assert.equal(report.spec, 1);
  assert.equal(report.href, 1);
  assert.equal(report.invalid, 0);
  assert.deepEqual(report.legacyKeys, ["builtin:observability"]);
  assert.equal(report.digests.length, 1);
});

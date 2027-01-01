import test from "node:test";
import assert from "node:assert/strict";

import {
  governanceReport,
  packageName,
  parseImports,
  validateRegistry,
} from "../lib/gate.mjs";

const baseRegistry = {
  watched: ["^echarts$", "^recharts$", "^antd$", "^shiki$", "^prismjs$"],
  entries: [
    {
      id: "chart-echarts",
      layer: "L3",
      package: "echarts",
      version: "^6.1.0",
      license: "Apache-2.0",
      status: "active",
      replacesGroup: "chart-engine",
      wrapper: "src/adapters/echarts",
      owner: "platform-ui",
      gzipKB: 373.6,
      measuredAt: "2026-12-30",
    },
    {
      id: "highlight-shiki",
      layer: "L3",
      package: "shiki",
      version: "^1.24.4",
      license: "MIT",
      status: "active",
      replacesGroup: "syntax-highlight",
      wrapper: "src/adapters/highlight",
      owner: "platform-ui",
      gzipKB: 10,
      measuredAt: "2026-12-30",
    },
    {
      id: "highlight-prismjs",
      layer: "L3",
      package: "prismjs",
      version: "^1.30.0",
      license: "MIT",
      status: "deprecated",
      replacesGroup: "syntax-highlight",
      wrapper: null,
      owner: "platform-ui",
      gzipKB: 12,
      measuredAt: "2026-12-30",
      replacedBy: "highlight-shiki",
    },
    {
      id: "banned-antd",
      layer: "L3",
      package: "antd",
      version: "—",
      license: "MIT",
      status: "banned",
      replacesGroup: "ui-kit",
      wrapper: null,
      owner: "platform-ui",
      gzipKB: null,
      measuredAt: null,
    },
  ],
};

test("parseImports separates runtime, type-only and dynamic imports", () => {
  const source = `
    import * as echarts from "echarts/core";
    import type { EChartsType } from "echarts";
    const x = await import("@xyflow/react");
    const React = require("react");
  `;
  const imports = parseImports(source, "src/x.ts");
  const bySpecifier = Object.fromEntries(imports.map((item) => [item.specifier, item]));
  assert.equal(bySpecifier["echarts/core"].pkg, "echarts");
  assert.equal(bySpecifier["echarts/core"].typeOnly, false);
  assert.equal(bySpecifier["echarts"].typeOnly, true);
  assert.equal(bySpecifier["@xyflow/react"].dynamic, true);
  assert.equal(bySpecifier.react.pkg, "react");
});

test("packageName handles scopes and relative paths", () => {
  assert.equal(packageName("@tanstack/react-table"), "@tanstack/react-table");
  assert.equal(packageName("echarts/charts"), "echarts");
  assert.equal(packageName("./local"), null);
  assert.equal(packageName("node:fs"), null);
});

test("validateRegistry requires every contract field", () => {
  const { errors } = validateRegistry({ entries: [{ id: "x", layer: "L9" }] });
  const codes = errors.map((item) => item.code);
  assert.ok(codes.includes("MISSING_REGISTRY_FIELD"));
  assert.ok(codes.includes("LAYER_INVALID"));
});

test("UNREGISTERED_DEPENDENCY: a governed capability without an entry fails", () => {
  const imports = parseImports(`import { LineChart } from "recharts";`, "web/src/Chart.tsx");
  const { errors } = governanceReport({ registry: baseRegistry, imports });
  const hit = errors.find((item) => item.code === "UNREGISTERED_DEPENDENCY");
  assert.ok(hit, "expected an UNREGISTERED_DEPENDENCY error");
  assert.match(hit.message, /recharts/);
});

test("UNREGISTERED_DEPENDENCY: ungoverned packages stay quiet", () => {
  const imports = parseImports(`import { createPortal } from "react-dom";`, "src/x.ts");
  const { errors } = governanceReport({ registry: baseRegistry, imports });
  assert.equal(errors.filter((item) => item.code === "UNREGISTERED_DEPENDENCY").length, 0);
});

test("BANNED_DEPENDENCY: importing a banned UI kit fails", () => {
  const imports = parseImports(`import { Button } from "antd";`, "web/src/Page.tsx");
  const { errors } = governanceReport({ registry: baseRegistry, imports });
  assert.ok(errors.some((item) => item.code === "BANNED_DEPENDENCY"));
});

test("DUPLICATE_RUNTIME: two active engines in one group cannot both be imported", () => {
  const registry = structuredClone(baseRegistry);
  registry.entries.push({
    id: "chart-uplot",
    layer: "L3",
    package: "uplot",
    version: "^1.6.0",
    license: "MIT",
    status: "active",
    replacesGroup: "chart-engine",
    wrapper: "src/adapters/uplot",
    owner: "platform-ui",
    gzipKB: 20,
    measuredAt: "2026-12-30",
  });
  const imports = [
    ...parseImports(`import * as echarts from "echarts/core";`, "src/a.ts"),
    ...parseImports(`import uPlot from "uplot";`, "src/b.ts"),
  ];
  const { errors } = governanceReport({ registry, imports });
  const hit = errors.find((item) => item.code === "DUPLICATE_RUNTIME");
  assert.ok(hit, "expected a DUPLICATE_RUNTIME error");
  assert.match(hit.message, /echarts, uplot|uplot, echarts/);
});

test("DUPLICATE_RUNTIME ratchet: deprecated predecessor warns, then fails under --strict", () => {
  const imports = [
    ...parseImports(`import { codeToHtml } from "shiki";`, "web/src/a.ts"),
    ...parseImports(`import Prism from "prismjs";`, "facet/web/src/b.ts"),
  ];
  const lenient = governanceReport({ registry: baseRegistry, imports });
  assert.equal(lenient.errors.filter((item) => item.code === "DEPRECATED_IN_USE").length, 0);
  assert.ok(lenient.warnings.some((item) => item.code === "DEPRECATED_IN_USE"));

  const strict = governanceReport({ registry: baseRegistry, imports, strict: true });
  assert.ok(strict.errors.some((item) => item.code === "DEPRECATED_IN_USE"));
});

test("clean tree: one active per group produces no governance errors", () => {
  const imports = parseImports(`import * as echarts from "echarts/core";`, "src/chart.ts");
  const { errors } = governanceReport({ registry: baseRegistry, imports });
  assert.deepEqual(
    errors.map((item) => item.code),
    []
  );
});

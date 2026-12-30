import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findHeavySyncImports, measureApp, evaluateBudgets } from "../lib/budget.mjs";
import { parseImports } from "../lib/gate.mjs";

const surfaces = { entry: { budget: 1 }, dashboard: { budget: 260 } };
const apps = [{ id: "demo", root: ".", surface: "entry", manifest: "dist/manifest.json" }];

test("HEAVY_DEP_SYNC_IMPORT: a static echarts import is a failure, dynamic is not", () => {
  const staticImports = parseImports(`import * as echarts from "echarts";`, "src/chart.ts");
  const dynamicImports = parseImports(`const echarts = await import("echarts/core");`, "src/chart.ts");
  assert.equal(findHeavySyncImports(staticImports).length, 1);
  assert.equal(findHeavySyncImports(dynamicImports).length, 0);
});

test("HEAVY_DEP_SYNC_IMPORT is a warning by default and a failure under --strict", () => {
  const heavySync = [{ file: "web/src/chart.ts", package: "echarts", specifier: "echarts" }];
  const measurements = { demo: { mode: "all-chunks", gzipKB: 0.5, chunks: 1 } };
  const lenient = evaluateBudgets({ apps, surfaces, measurements, heavySync });
  assert.equal(lenient.errors.length, 0);
  assert.ok(lenient.warnings.some((item) => item.code === "HEAVY_DEP_SYNC_IMPORT"));

  const strict = evaluateBudgets({ apps, surfaces, measurements, heavySync, strict: true });
  assert.ok(strict.errors.some((item) => item.code === "HEAVY_DEP_SYNC_IMPORT"));
});

test("BUDGET_EXCEEDED: measured gzip above the surface budget fails", () => {
  const { errors } = evaluateBudgets({
    apps,
    surfaces,
    measurements: { demo: { mode: "all-chunks", gzipKB: 12, chunks: 3 } },
    heavySync: [],
  });
  assert.ok(errors.some((item) => item.code === "BUDGET_EXCEEDED"));
});

test("within budget passes", () => {
  const { errors } = evaluateBudgets({
    apps,
    surfaces: { entry: { budget: 180 } },
    measurements: { demo: { mode: "all-chunks", gzipKB: 120, chunks: 4 } },
    heavySync: [],
  });
  assert.deepEqual(errors, []);
});

test("NO_BUILD is reported, never treated as passing silently", () => {
  const { errors, warnings } = evaluateBudgets({
    apps,
    surfaces,
    measurements: { demo: null },
    heavySync: [],
  });
  assert.deepEqual(errors, []);
  assert.ok(warnings.some((item) => item.code === "NO_BUILD"));
});

test("measureApp reads a vite manifest and sums entry chunk gzip", () => {
  const root = mkdtempSync(join(tmpdir(), "fc-budget-"));
  mkdirSync(join(root, "dist", "assets"), { recursive: true });
  writeFileSync(join(root, "dist", "assets", "entry.js"), "x".repeat(2048));
  writeFileSync(
    join(root, "dist", "manifest.json"),
    JSON.stringify({
      "index.html": { file: "assets/entry.js", isEntry: true, imports: [] },
    })
  );
  const measured = measureApp({ root, manifest: "dist/manifest.json" });
  assert.equal(measured.mode, "manifest");
  assert.equal(measured.chunks, 1);
  assert.ok(measured.gzipKB < 3, "a 2KB chunk gzips far below 3KB");
});

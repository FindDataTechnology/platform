#!/usr/bin/env node
/**
 * The sync-graph reader and the heavy rule that consumes it.
 *
 * Two failure modes worth pinning:
 *   - the walk must cross relative edges ("./App"), because that is how the real
 *     entry reaches its app — a package-only scanner silently returns a tiny graph
 *     and the heavy rule then passes everything;
 *   - the walk must stop at dynamic edges, or a canvas behind lazy() is judged as
 *     if it shipped in the first paint.
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { parseModuleEdges, resolveSpecifier, scanModuleEdges, syncGraphFiles } from "../lib/import-graph.mjs";
import { findHeavySyncImports } from "../lib/budget.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "facet-import-graph-"));
  const put = (rel, body) => {
    const file = join(root, rel);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, body);
  };
  put(
    "src/main.tsx",
    [
      'import App from "./App";',
      'import { warm } from "@/lib/warm";',
      'const Canvas = lazy(() => import("./canvas/FleetCanvas"));',
      'import type { Node } from "@xyflow/react";',
      "",
    ].join("\n")
  );
  put("src/App.tsx", 'import { Panel } from "./components/Panel";\n');
  put("src/components/Panel/index.tsx", 'import "echarts";\nexport const Panel = 1;\n');
  put("src/lib/warm.ts", 'export const warm = () => import("@xyflow/react");\n');
  put("src/canvas/FleetCanvas.tsx", 'import { ReactFlow } from "@xyflow/react";\n');
  return root;
}

test("parseModuleEdges reads relative, alias, export-from and dynamic edges", () => {
  const edges = parseModuleEdges(
    ['import a from "./a";', 'export { b } from "./b";', 'const c = await import("./c");', 'import "./side.css";'].join("\n")
  );
  assert.deepEqual(
    edges.map((edge) => `${edge.specifier}:${edge.dynamic ? "dynamic" : "static"}`).sort(),
    ["./a:static", "./b:static", "./c:dynamic", "./side.css:static"]
  );
});

test("resolveSpecifier probes extensions, index files and aliases", () => {
  const root = fixture();
  assert.equal(resolveSpecifier(join(root, "src/main.tsx"), "./App"), join(root, "src/App.tsx"));
  assert.equal(
    resolveSpecifier(join(root, "src/App.tsx"), "./components/Panel"),
    join(root, "src/components/Panel/index.tsx")
  );
  assert.equal(resolveSpecifier(join(root, "src/main.tsx"), "@/lib/warm", { "@": join(root, "src") }), join(root, "src/lib/warm.ts"));
  assert.equal(resolveSpecifier(join(root, "src/main.tsx"), "react"), null);
});

test("syncGraphFiles crosses static edges and stops at dynamic ones", () => {
  const root = fixture();
  const graph = syncGraphFiles({
    root,
    imports: scanModuleEdges(root, ["src"]),
    entries: ["src/main.tsx"],
    aliases: { "@": join(root, "src") },
  });
  const rel = new Set([...graph].map((file) => file.slice(root.length + 1).replace(/\//g, "/")));
  assert.ok(rel.has("src/main.tsx"));
  assert.ok(rel.has("src/App.tsx"), "relative edge ./App must be crossed");
  assert.ok(rel.has("src/components/Panel/index.tsx"), "index resolution must be crossed");
  assert.ok(rel.has("src/lib/warm.ts"), "alias edge must be crossed");
  assert.ok(!rel.has("src/canvas/FleetCanvas.tsx"), "a lazily imported canvas is not first paint");
});

test("the heavy rule ignores static imports outside the sync graph", () => {
  const root = fixture();
  const graph = syncGraphFiles({
    root,
    imports: scanModuleEdges(root, ["src"]),
    entries: ["src/main.tsx"],
    aliases: { "@": join(root, "src") },
  });
  const imports = [
    { file: "src/components/Panel/index.tsx", specifier: "echarts", pkg: "echarts", dynamic: false, typeOnly: false },
    { file: "src/canvas/FleetCanvas.tsx", specifier: "@xyflow/react", pkg: "@xyflow/react", dynamic: false, typeOnly: false },
    { file: "src/main.tsx", specifier: "@xyflow/react", pkg: "@xyflow/react", dynamic: false, typeOnly: true },
  ];
  const hits = findHeavySyncImports(imports, ["echarts", "@xyflow/react"], {
    inSyncGraph: (item) => graph.has(join(root, item.file)),
  });
  assert.deepEqual(
    hits.map((hit) => hit.file),
    ["src/components/Panel/index.tsx"]
  );
});

test("without a sync graph every static heavy import counts (conservative default)", () => {
  const imports = [
    { file: "a.ts", specifier: "echarts", pkg: "echarts", dynamic: false, typeOnly: false },
    { file: "b.ts", specifier: "echarts", pkg: "echarts", dynamic: false, typeOnly: false },
  ];
  assert.equal(findHeavySyncImports(imports, ["echarts"]).length, 2);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { lintImportsSource, runImportLint } from "../scripts/lint-imports.mjs";

test("third-party UI import is rejected with a replacement", () => {
  const errors = lintImportsSource('import { Button } from "antd";\n', { file: "web/src/x.tsx", repoRelative: "web/src/x.tsx" });
  assert.equal(errors[0].code, "IMPORT_THIRD_PARTY_UI");
  assert.match(errors[0].fix, /@finddatatechnology\/facet-components/);
});

test("cross-app source import is rejected for relative and alias forms", () => {
  const relative = lintImportsSource('import { x } from "../../web/src/lib/x";\n', { file: "facet/web/src/x.tsx", repoRelative: "facet/web/src/x.tsx" });
  assert.equal(relative[0].code, "IMPORT_CROSS_APP_SOURCE");
  const alias = lintImportsSource('import { x } from "@/lib/x";\n', { file: "facet/web/src/x.tsx", repoRelative: "facet/web/src/x.tsx" });
  assert.equal(alias[0].code, "IMPORT_CROSS_APP_SOURCE");
  const ownAlias = lintImportsSource('import { x } from "@/lib/x";\n', { file: "web/src/x.tsx", repoRelative: "web/src/x.tsx" });
  assert.deepEqual(ownAlias, []);
});

test("components/ui implementation copy is rejected; pure re-export passes", () => {
  const copy = lintImportsSource("export function Demo() { return <button />; }\n", { file: "web/src/components/ui/demo.tsx", repoRelative: "web/src/components/ui/demo.tsx" });
  assert.equal(copy[0].code, "COMPONENT_COPY");
  const reexport = lintImportsSource('export * from "@finddatatechnology/facet-components";\n', { file: "web/src/components/ui/demo.tsx", repoRelative: "web/src/components/ui/demo.tsx" });
  assert.deepEqual(reexport, []);
});

test("negative fixtures: exit nonzero and --json carries each error code", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-imports-"));
  fs.mkdirSync(path.join(dir, "facet/web/src/components/ui"), { recursive: true });
  fs.writeFileSync(path.join(dir, "facet/web/src/a.tsx"), 'import { Button } from "antd";\nimport { x } from "../../web/src/lib/x";\n');
  fs.writeFileSync(path.join(dir, "facet/web/src/components/ui/demo.tsx"), "export function Demo() { return <div />; }\n");
  const result = runImportLint(["--json", "--roots", "facet/web/src"], { cwd: dir });
  assert.equal(result.exitCode, 1);
  const codes = new Set(JSON.parse(result.output).errors.map((error) => error.code));
  assert.ok(codes.has("IMPORT_THIRD_PARTY_UI"));
  assert.ok(codes.has("IMPORT_CROSS_APP_SOURCE"));
  assert.ok(codes.has("COMPONENT_COPY"));
});

test("real web/src has zero false positives", () => {
  const result = runImportLint(["--roots", "web/src"]);
  assert.equal(result.exitCode, 0, result.output);
});

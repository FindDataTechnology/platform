import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { auditRepo, classifyOrphans, orphanLane, renderMarkdown } from "./audit-test-debt.mjs";

test("classifyOrphans names known lanes and leaves everything else as an unknown orphan", () => {
  const testFiles = ["app/test/a.test.mjs", "web/src/x.test.ts", "random/orphan.test.js", "e2e/a.spec.js"];
  const unit = ["web/src/x.test.ts"];
  const orphans = classifyOrphans(testFiles, ["web/src/x.test.ts"]);
  assert.deepEqual(
    orphans.map((o) => [o.file, Boolean(o.lane)]),
    [
      ["app/test/a.test.mjs", true],
      ["e2e/a.spec.js", true],
      ["random/orphan.test.js", false],
    ],
  );
  assert.equal(orphanLane("packages/facet-components/test/logic/form.test.ts"), "package CI (vitest/tsx)");
  assert.equal(unit.length, 1);
});

test("auditRepo counts direct-import referenced sources and unreferenced triage gaps", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "test-debt-audit-"));
  try {
    fs.mkdirSync(path.join(repo, "lib"), { recursive: true });
    fs.mkdirSync(path.join(repo, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(repo, "lib", "used.js"), "export const used = 1;\n");
    fs.writeFileSync(path.join(repo, "lib", "orphan.js"), "export const orphan = 1;\nexport const two = 2;\n");
    fs.writeFileSync(path.join(repo, "lib", "gap.js"), "export const gap = 1;\n");
    fs.writeFileSync(path.join(repo, "lib", "used.test.js"), "import { used } from './used.js';\n");
    fs.writeFileSync(path.join(repo, "scripts", "test-existing.mjs"), "import '../lib/used.js';\n");
    fs.writeFileSync(path.join(repo, "scripts", "test-helper.mjs"), "import '../lib/orphan.js';\n");
    fs.writeFileSync(path.join(repo, "random.test.js"), "// stray test file\n");

    const report = auditRepo(repo, { top: 5 });
    assert.equal(report.schema, "test-debt-audit/1");
    assert.equal(report.summary.orphanTestFiles, 1);
    assert.equal(report.summary.orphanOutsideKnownLanes, 1);
    const lib = report.areas.find((a) => a.id === "lib");
    assert.equal(lib.sourceFiles, 3);
    assert.equal(lib.referencedFiles, 2);
    assert.equal(lib.unreferencedFiles, 1);
    assert.equal(lib.topGaps[0].file, "lib/gap.js");
    const md = renderMarkdown(report);
    assert.match(md, /测试债盘点/);
    assert.match(md, /lib\/gap\.js/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
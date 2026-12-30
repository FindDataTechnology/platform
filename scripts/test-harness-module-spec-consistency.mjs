// harness-library-modules spec <-> catalog data consistency (report-declarative-module-host-support §4.2).
// Run: node scripts/test-harness-module-spec-consistency.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const SPEC = new URL("../openspec/specs/harness-library-modules/spec.md", import.meta.url);
const DELTA = new URL("../openspec/changes/narrow-module-landing-to-declared-host/specs/harness-library-modules/spec.md", import.meta.url);
const catalog = JSON.parse(readFileSync(new URL("../lib/harness-catalog.json", import.meta.url), "utf8"));

// The spec must not promise landing on a host the catalog marks unsupported.
// It is satisfied either when the main spec is already narrowed (post-archive)
// or while the narrowing change is still unarchived (delta present).
function narrowedSpec() {
  const base = readFileSync(SPEC, "utf8");
  if (!/落到订阅者 cell 的对应模块集合/.test(base)) return base;
  assert.ok(existsSync(DELTA), "spec still claims subscriber-cell landing while no narrowing delta is pending");
  return "";
}

test("spec no longer claims landing on hosts the catalog marks unsupported", () => {
  const narrowed = narrowedSpec();
  if (narrowed) assert.match(narrowed, /声明了该 kinds 落点的宿主/);
});

test("catalog dsh module declarations are all unsupported", () => {
  const dsh = catalog.harnesses.find((h) => h.id === "dsh");
  for (const kind of ["instructions", "commands", "rules", "subagents"]) {
    const decl = dsh.modules?.[kind];
    assert.ok(decl, `dsh must declare a level for ${kind}`);
    assert.equal(decl.level, "unsupported", `dsh ${kind} must be unsupported`);
    assert.match(decl.reason ?? "", /persona/i, `dsh ${kind} reason should name the persona equivalent`);
  }
});
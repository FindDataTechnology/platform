#!/usr/bin/env node
// ── frozen-old-primitive gate tests (component-library-base-ui 5.2) ──────────
// Three judgments, every one proven on REAL content rather than on a shape this
// test invented:
//   存量不误伤 — a real adopted page, copied verbatim with its pin, passes (exit 0)
//   新引用即红 — the same page plus one `import { … } from "@/components/ui/button"`
//                fails through the REAL CLI exit code and names that file
//   旧原语已标 — all 19 web/src/components/ui/*.tsx carry @deprecated
// Plus the pure detectors (specifiers vs prose, alias boundaries), the freeze
// scope, and a pin-drift guard so the shipped pin can never quietly disagree
// with the tree. The pin is hand-edited and only shrinks; a migrated surface
// must delete its line in the same change, which is what the drift guard holds.
//
//   node --test scripts/test-design-lint-freeze.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, cpSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  oldPrimitiveRefs,
  shouldFreezeScan,
  scanFrozenImports,
  compareFrozen,
  FROZEN_OLD_PRIMITIVE,
  FROZEN_RULE,
} from "./design-lint.mjs";

const projectRoot = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const webSrc = path.join(projectRoot, "web", "src");
const CLI = path.join(projectRoot, "scripts", "design-lint.mjs");

/** Run the real CLI over a given web/src root. Returns {status, out, err, json}. */
function runCli(srcRoot, { json = true } = {}) {
  const args = [CLI, ...(json ? ["--json"] : []), "--src", srcRoot];
  const r = spawnSync(process.execPath, args, { cwd: projectRoot, encoding: "utf8" });
  let parsed = null;
  if (json && r.stdout) {
    try {
      parsed = JSON.parse(r.stdout);
    } catch {
      throw new Error(`design-lint --json did not emit JSON (status ${r.status}): ${r.stdout}\n${r.stderr}`);
    }
  }
  return { status: r.status, out: r.stdout, err: r.stderr, json: parsed };
}

// ── oldPrimitiveRefs: module specifiers only ────────────────────────────────
test("every import form of an old primitive is a reference", () => {
  const src = [
    'import { Button } from "@/components/ui/button";',
    'import {',
    '  Dialog,',
    '  DialogContent,',
    '} from "@/components/ui/dialog";',
    'import "@/components/ui/portal";',
    'export { showToast } from "@/components/ui/toast";',
    'const lazy = () => import("@/components/ui/select");',
    'const dyn = require("@/components/ui/switch");',
  ].join("\n");
  assert.deepEqual(oldPrimitiveRefs(src), [
    "@/components/ui/button",
    "@/components/ui/dialog",
    "@/components/ui/portal",
    "@/components/ui/toast",
    "@/components/ui/select",
    "@/components/ui/switch",
  ]);
});

test("prose, comments and look-alike aliases are NOT references", () => {
  const src = [
    '// import { Button } from "@/components/ui/button" — the old path, kept as a note',
    '/* import { Card } from "@/components/ui/card" */',
    'const note = "@/components/ui/button is frozen";',
    'const t = `use @/components/ui/toast instead`;',
    'import { Card } from "@/components/ui-kit/card";',
    'import { G } from "@/components/uiplay";',
    'import { FormDialog } from "@finddatatechnology/facet-components";',
    'import { cn } from "@/lib/utils";',
  ].join("\n");
  assert.deepEqual(oldPrimitiveRefs(src), []);
});

test("a line comment that MENTIONS /* cannot mask the real imports below it", () => {
  // Measured on App.tsx: "the older /extensions/*) redirect into their Settings
  // section" is a line comment, and the whole-file naive stripper opened a
  // phantom block comment there and blanked 22k characters — imports included.
  // A masked import is a silent pass, so the freeze detector is line-aware.
  const src = [
    "// Routes for the React SPA. The older /extensions/*) redirect into Settings.",
    'import { RouteSkeleton } from "@/components/ui/route-skeleton";',
    'import { ToastV2Host } from "@/components/ui/toast";',
    'const url = "https://example.com/a//b";',
    'import { Button } from "@/components/ui/button";',
  ].join("\n");
  assert.deepEqual(oldPrimitiveRefs(src), [
    "@/components/ui/route-skeleton",
    "@/components/ui/toast",
    "@/components/ui/button",
  ]);
});

test("a block comment spanning lines is dropped, and a // inside it does not leak", () => {
  const src = [
    "/* legacy note:",
    '// import { Old } from "@/components/ui/card"',
    'it said use "@/components/ui/card" */',
    'import { Input } from "@/components/ui/input";',
    "const after = 1; // trailing note about @/components/ui/button",
  ].join("\n");
  assert.deepEqual(oldPrimitiveRefs(src), ["@/components/ui/input"]);
});

// ── freeze scope ───────────────────────────────────────────────────────────
test("freeze scope = pages/** + components/**, with the primitives dir exempt", () => {
  assert.equal(shouldFreezeScan("web/src/pages/ResourcesPage.tsx"), true);
  assert.equal(shouldFreezeScan("web/src/components/fleet/OwnerBoardStrip.tsx"), true);
  assert.equal(shouldFreezeScan("web/src/components/fleet/pick.ts"), true);
  assert.equal(shouldFreezeScan("web/src/components/ui/button.tsx"), false, "ui/ IS the frozen set");
  assert.equal(shouldFreezeScan("web/src/pages/Legacy.md"), false);
  // Documented gap, asserted so it cannot be mistaken for coverage: the app
  // shell imports RouteSkeleton/ToastV2Host today and is outside the freeze
  // scope (design D5 names pages/** + components/** only).
  assert.equal(shouldFreezeScan("web/src/App.tsx"), false);
});

test("components/ui is never scanned by the freeze pass, though it imports itself", () => {
  const scan = scanFrozenImports(webSrc);
  assert.ok(
    [...scan.keys()].every((rel) => !rel.includes("/components/ui/")),
    `ui/ leaked into the freeze scan: ${[...scan.keys()].filter((k) => k.includes("/components/ui/"))}`
  );
});

// ── compareFrozen: the pin decides, exactly ─────────────────────────────────
test("a pinned count passes, one more import fails and points at the file", () => {
  const pin = { "web/src/pages/A.tsx": 2 };
  assert.deepEqual(compareFrozen(new Map([["web/src/pages/A.tsx", { count: 2 }]]), pin).violations, []);
  const { violations } = compareFrozen(new Map([["web/src/pages/A.tsx", { count: 3 }]]), pin);
  assert.deepEqual(violations, [
    { file: "web/src/pages/A.tsx", rule: FROZEN_RULE, found: 3, allowed: 2 },
  ]);
});

test("a surface with no pin may not import a primitive at all", () => {
  const { violations } = compareFrozen(new Map([["web/src/pages/BrandNew.tsx", { count: 1 }]]), {});
  assert.deepEqual(violations, [
    { file: "web/src/pages/BrandNew.tsx", rule: FROZEN_RULE, found: 1, allowed: 0 },
  ]);
});

test("dropping below the pin is a tighten hint, not a failure", () => {
  const { violations, tightened } = compareFrozen(new Map([["web/src/pages/A.tsx", { count: 0 }]]), {
    "web/src/pages/A.tsx": 2,
  });
  assert.equal(violations.length, 0);
  assert.deepEqual(tightened, [{ file: "web/src/pages/A.tsx", rule: FROZEN_RULE, found: 0, allowed: 2 }]);
});

test("a partial tree does not report vanished pins as tightenings (--changed path)", () => {
  const { tightened } = compareFrozen(new Map(), { "web/src/pages/Elsewhere.tsx": 3 }, { reportVanished: false });
  assert.deepEqual(tightened, []);
});

// ── the shipped pin vs the live tree ────────────────────────────────────────
test("the shipped pin matches the live tree exactly (only-shrink, no drift)", () => {
  const scan = scanFrozenImports(webSrc);
  const { violations, tightened } = compareFrozen(scan, FROZEN_OLD_PRIMITIVE, { reportVanished: false });
  assert.deepEqual(
    violations,
    [],
    `the tree imports more old primitives than the pin allows:\n${violations.map((v) => `  ${v.file} ${v.found}>${v.allowed}`).join("\n")}`
  );
  assert.deepEqual(
    tightened,
    [],
    `a surface shed old-primitive imports — delete its line from FROZEN_OLD_PRIMITIVE in the same change:\n${tightened.map((t) => `  ${t.file} ${t.found}/${t.allowed}`).join("\n")}`
  );
  assert.ok(Object.keys(FROZEN_OLD_PRIMITIVE).length > 100, "the pin must cover the real adopter set");
});

// ── the real gate is green on the real tree ────────────────────────────────
test("design-lint exit 0 on the repository (gas ratchet + freeze both quiet)", () => {
  const r = runCli(webSrc);
  assert.equal(r.status, 0, `design-lint went red on the shipped tree: ${r.out}\n${r.err}`);
  assert.deepEqual(r.json.newViolations, []);
  assert.deepEqual(r.json.frozen.violations, []);
});

// ── RED on real data: a real adopted page + one new import ─────────────────
test("a real adopted page + one new old-primitive import fails and names the file", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "design-lint-freeze-"));
  const srcCopy = path.join(tmp, "web", "src");
  cpSync(webSrc, srcCopy, { recursive: true });
  try {
    // An "已接入页面": it already imports old primitives, so it carries a pin.
    const rel = "web/src/pages/ResourcesPage.tsx";
    const page = path.join(srcCopy, "pages", "ResourcesPage.tsx");
    const pinned = FROZEN_OLD_PRIMITIVE[rel];
    assert.ok(
      pinned > 0,
      `${rel} must already import old primitives — the red case has to fire on a pinned file, not on an empty one`
    );

    // Control: the verbatim copy is green through the same CLI path.
    const before = runCli(srcCopy);
    assert.equal(before.status, 0, `verbatim copy went red before any edit: ${before.out}\n${before.err}`);
    assert.deepEqual(before.json.frozen.violations, [], "the pin must not fire on imports that already existed");

    // The spec's negative: add one more primitive import to this page.
    appendFileSync(page, '\nimport { Button } from "@/components/ui/button";\n');

    const after = runCli(srcCopy, { json: false });
    assert.equal(after.status, 1, `the gate stayed green on a NEW old-primitive import:\n${after.out}\n${after.err}`);
    assert.ok(
      after.err.includes(`${rel}: ${FROZEN_RULE}`),
      `design-lint must name the offending file and rule, got:\n${after.err}`
    );

    const detail = runCli(srcCopy);
    const relViolations = detail.json.frozen.violations.filter((v) => v.file === rel);
    assert.deepEqual(relViolations, [{ file: rel, rule: FROZEN_RULE, found: pinned + 1, allowed: pinned }]);
    assert.equal(detail.json.frozen.violations.length, 1, "exactly one surface moved — nothing else may fire");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the app shell is outside the freeze scope (stated gap, not silent coverage)", () => {
  const shell = fs.readFileSync(path.join(webSrc, "App.tsx"), "utf8");
  const refs = oldPrimitiveRefs(shell);
  assert.ok(refs.length > 0, "App.tsx still imports old primitives today — the gap is real");
  assert.equal(shouldFreezeScan("web/src/App.tsx"), false);
});

// ── the 19 primitives carry the deprecation marker ─────────────────────────
test("every frozen primitive is marked @deprecated (19/19) and points at the new library", () => {
  const dir = path.join(webSrc, "components", "ui");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".tsx")).sort();
  assert.equal(files.length, 19, `the frozen set is 19 primitives, found ${files.length}`);
  for (const f of files) {
    const head = fs.readFileSync(path.join(dir, f), "utf8").split("\n").slice(0, 12).join("\n");
    assert.match(head, /@deprecated/, `${f} lost its @deprecated marker`);
    assert.match(head, /@finddatatechnology\/facet-components/, `${f} must name the replacement library`);
    assert.match(head, /docs\/component-library-migration\.md/, `${f} must point at the migration map`);
  }
});

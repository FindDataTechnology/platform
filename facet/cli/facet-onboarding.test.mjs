// tide-portable-onboarding 3.1: the onboarding surface is three pure helpers
// (entry ladder / next steps / doctor row) plus a whole-tree first-party
// install. Pure = probe results are injected, so nothing here depends on the
// PATH of the machine running the test.
//
// Run: node --test facet/cli/facet-onboarding.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  tideEntryLadder,
  onboardingNextSteps,
  doctorTideRow,
  copySkillAux,
  installFirstPartyGuides,
} from "./facet.js";

const HERE = import.meta.dirname;
const REPO = path.resolve(HERE, "..", "..");
const TIDE_PACK = path.join(REPO, "packs", "tide-guide");

function withHome(home, fn) {
  const prev = { HOME: process.env.HOME, FACET_HOME: process.env.FACET_HOME, FACET_APPLIED_PATH: process.env.FACET_APPLIED_PATH };
  process.env.HOME = home;
  process.env.FACET_HOME = home;
  delete process.env.FACET_APPLIED_PATH;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

test("entry ladder: tide → facet tide → npx, in that order, no execution", () => {
  assert.deepEqual(tideEntryLadder({ hasTide: true, hasFacet: true }), { command: "tide", via: "tide", argsPrefix: [] });
  assert.deepEqual(tideEntryLadder({ hasTide: false, hasFacet: true }), { command: "facet tide", via: "facet", argsPrefix: ["tide"] });
  assert.deepEqual(tideEntryLadder({ hasTide: false, hasFacet: false }), {
    command: "npx --yes @finddatatechnology/facet tide",
    via: "npx",
    argsPrefix: ["tide"],
  });
  // No probes at all means no assumption that `tide` exists.
  assert.equal(tideEntryLadder().via, "npx");
  assert.equal(tideEntryLadder({ hasTide: true }).via, "tide", "tide wins whenever it is reachable");
});

test("next steps name facet doctor, the resting entry's status, and tide-onboard", () => {
  const onPath = onboardingNextSteps({ entry: tideEntryLadder({ hasTide: true, hasFacet: true }) });
  for (const needle of ["facet doctor", "tide status", "tide-onboard"]) {
    assert.ok(onPath.includes(needle), `next steps must mention ${needle}`);
  }

  const viaFacet = onboardingNextSteps({ entry: tideEntryLadder({ hasTide: false, hasFacet: true }) });
  assert.ok(viaFacet.includes("facet tide status"), "the alias form is what gets printed when tide is not on PATH");
  assert.ok(!/(^|\n)\s*·\s+tide status/.test(viaFacet), "never hand back a bare `tide` that would not resolve");

  const viaNpx = onboardingNextSteps({ entry: tideEntryLadder({}) });
  assert.ok(viaNpx.includes("npx --yes @finddatatechnology/facet tide status"));
  assert.ok(viaNpx.includes("facet doctor"), "doctor stays reachable through the same ladder");
});

test("doctor row: ✓ when tide is on PATH, advisory (never red) on the alias", () => {
  const onPath = doctorTideRow({ hasTide: true, hasFacet: true });
  assert.equal(onPath.ok, true);
  assert.equal(onPath.next, null);

  const alias = doctorTideRow({ hasTide: false, hasFacet: true });
  assert.equal(alias.ok, null, "an equivalent entry is advisory — it must not change the exit code");
  assert.ok(alias.label.includes("facet tide"), "label names the prefix that does work");
  assert.ok(alias.next && alias.next.includes("tide-onboard"), "next points at the onboard skill");

  const none = doctorTideRow({ hasTide: false, hasFacet: false });
  assert.equal(none.ok, null, "a missing CLI is still not a red: the npx ladder exists");
  assert.ok(none.label.includes("npx"));
  assert.ok(none.next.includes("npx"));
});

test("install lands references/** next to SKILL.md, byte-identical to the pack", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-onboard-"));
  try {
    await withHome(home, async () => {
      const out = await installFirstPartyGuides({ harness: "claude-code" });
      const tide = out.results.find((r) => r.packId === "tide-guide");
      assert.ok(tide && tide.status !== "absent", "tide-guide was installed");

      const src = path.join(TIDE_PACK, "skills", "tide-dispatch", "references", "dispatch-internals.md");
      const dst = path.join(home, ".claude", "skills", "tide-dispatch", "references", "dispatch-internals.md");
      assert.ok(fs.existsSync(dst), "references/ must land with the skill, not only SKILL.md");
      assert.equal(fs.readFileSync(dst, "utf8"), fs.readFileSync(src, "utf8"), "byte-identical to the pack source");

      // Every reference file of every tide-guide skill, not just the sampled one.
      for (const skill of fs.readdirSync(path.join(TIDE_PACK, "skills"))) {
        const refs = path.join(TIDE_PACK, "skills", skill, "references");
        if (!fs.existsSync(refs)) continue;
        for (const file of fs.readdirSync(refs)) {
          const landed = path.join(home, ".claude", "skills", skill, "references", file);
          assert.ok(fs.existsSync(landed), `${skill}/references/${file} must land`);
        }
        assert.ok(
          tide.written.find((w) => w.name === skill)?.aux.length > 0,
          `${skill}: the install report names the aux files it wrote`,
        );
      }

      // The ledger hashes the WHOLE dir, so uninstall retracts references too.
      const ledger = await import("../../lib/applied-ledger.js");
      const row = ledger.list({ harness: "claude-code", packId: "tide-guide" }).find((r) => r.path.endsWith("tide-dispatch"));
      assert.ok(row, "tide-dispatch recorded in the applied ledger");
      assert.equal(row.hash, ledger.hashTree(path.join(home, ".claude", "skills", "tide-dispatch")));
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("copySkillAux keeps every write inside the skill dir", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-aux-"));
  const escapeName = `escape-${process.pid}-${Date.now()}.md`;
  try {
    const landed = copySkillAux({
      pack: { source: { kind: "local", dir: TIDE_PACK } },
      skill: { name: "tide-ask", files: { [`../${escapeName}`]: "nope", "extra/ok.md": "ok" } },
      skillDir: dir,
    });
    assert.ok(fs.existsSync(path.join(dir, "references", "ask-internals.md")), "references copied from the pack");
    assert.ok(fs.existsSync(path.join(dir, "extra", "ok.md")), "a nested files key lands");
    assert.equal(fs.existsSync(path.join(dir, "..", escapeName)), false, "a `..` files key must not escape");
    assert.ok(landed.every((p) => p.startsWith(path.resolve(dir) + path.sep)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

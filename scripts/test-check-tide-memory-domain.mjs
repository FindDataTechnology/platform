// add-tide-memory-domains 1.2: the gate that reports "not declared" without
// ever calling it green.
//
// The claims a later refactor would get wrong without a red test:
//   · the CURRENT fleet-packs shape (roles: no memory block; fleet: store/read/
//     write/process and no schema) is `pending` — report exits 0 AND says
//     `state=pending`, strict exits 1 naming the pack. `pending` is the negative
//     control: the fixture is the shape measured on fleet-packs' remote main
//     eb22904b, not a hypothetical;
//   · a declared `change` compiles and strict turns 0 while a silent fleet
//     template stays `fleet:pending` (documented non-blocker, design D1);
//   · any fleet key other than `change` is `fleet_conflict`, never a silent pick;
//   · an unknown/famously-wrong key is refused by the shared vocabulary and the
//     refusal names every known key (this file must not own a second list);
//   · a missing/broken manifest is a TOOL FAILURE (exit 2), never `pending`: a
//     deleted manifest must not read as a healthy absence;
//   · report downgrades ABSENCE only — a written-but-refused declaration exits 1
//     in both modes;
//   · no mode ever prints green/ok/pass, and the mode is never guessed.
//
//   node --test scripts/test-check-tide-memory-domain.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classifyTideMemoryPacks } from "./check-tide-memory-domain.mjs";

const GATE = fileURLToPath(new URL("./check-tide-memory-domain.mjs", import.meta.url));
const REPO = path.resolve(path.dirname(GATE), "..");

// fleet-packs remote main eb22904b (proposal Why, re-measured 2026-12-13 against
// the local `../fleet-packs` checkout): the roles manifest carries NO memory
// block at all; the fleet template carries exactly these four axes and no
// `schema`. This is the real fixture, not a stand-in.
const ROLES_MAIN = {
  name: "tide-coding-roles",
  version: "0.1.0",
  agents: [{ name: "实施岗" }, { name: "审核岗" }],
};
const FLEET_MAIN = {
  name: "tide-coding-fleet",
  memory: {
    store: { home: "member" },
    read: { scope: "own+shared" },
    write: { authority: "private" },
    process: { distill: "on" },
  },
};

const rolesWithKeyBy = (keyBy) => ({ ...ROLES_MAIN, memory: { schema: { key_by: keyBy } } });
const fleetWithKeyBy = (keyBy) => ({
  ...FLEET_MAIN,
  memory: { ...FLEET_MAIN.memory, schema: { key_by: keyBy } },
});

/** The spec's four fields, in order, one line per pack. */
const PACK_LINE = /^pack=tide-coding-(?:roles|fleet) declared=\S+ effective=\S+ state=\S+$/m;

// "MUST NOT 输出 green/ok/pass": word boundaries on purpose — a tmp path or a
// parse error may legitimately contain those letter runs inside other words.
const GREEN_WORDS = /\b(green|ok|pass)\b/i;

/**
 * Build a fleet-packs-shaped temp root and run the gate against it.
 *
 * `null` omits a manifest (the "file missing" case); `*Text` writes a raw body
 * (the "not JSON" / "JSON but not an object" cases).
 */
function runGate(t, { roles = ROLES_MAIN, fleet = FLEET_MAIN, rolesText, fleetText } = {}, args = ["--report"]) {
  const root = mkdtempSync(path.join(tmpdir(), "fleet-packs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dirs = {
    roles: path.join(root, "tide", "tide-coding-roles"),
    fleet: path.join(root, "tide", "tide-coding-fleet"),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const land = (dir, manifest, text) => {
    if (text !== undefined) writeFileSync(path.join(dir, "manifest.json"), text);
    else if (manifest !== null) writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  };
  land(dirs.roles, roles, rolesText);
  land(dirs.fleet, fleet, fleetText);

  const r = spawnSync(process.execPath, [GATE, ...args], {
    encoding: "utf8",
    env: { ...process.env, FLEET_PACKS_ROOT: root },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", root };
}

// ── the measured shape: pending is reported, never announced as green ───────

test("report on the fleet-packs main shape: rc 0, state=pending, no green/ok/pass", (t) => {
  const r = runGate(t, {}, ["--report"]);

  assert.equal(r.status, 0, `report of an absence exits 0\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, PACK_LINE, "the spec's {pack, declared, effective, state} line");
  assert.match(r.stdout, /^pack=tide-coding-roles declared=none effective=none state=pending$/m);
  assert.match(r.stdout, /^pack=tide-coding-fleet declared=none effective=none state=pending$/m);
  assert.match(r.stdout, /roles:pending/, "the spec names this exact token");
  assert.match(r.stdout, /fleet:pending/);
  assert.match(r.stdout, /^note: NOT DECLARED tide-coding-roles/m, "the consequence is stated, on stdout, because the run exits 0");
  assert.equal(GREEN_WORDS.test(r.stdout + r.stderr), false, "pending must never be dressed as a pass");
  assert.equal(r.stderr.trim(), "", "an absence is reported, not complained about");
});

test("strict on the same shape: rc 1, names the roles pack and the missing path", (t) => {
  const r = runGate(t, {}, ["--strict"]);

  assert.equal(r.status, 1);
  assert.match(r.stderr, /tide-coding-roles/, "which pack");
  assert.match(r.stderr, /state=pending/, "what state");
  assert.match(r.stderr, /memory\.schema\.key_by/, "which path");
  assert.match(r.stderr, /change/, "what to declare");
  assert.match(r.stderr, /template\.json|cast_fleet_template\.py/, "where the single source lives");
  assert.match(r.stdout, /roles:pending/);
});

// ── the declaration landed: strict turns green, fleet silence does not block ─

test("roles declares change, fleet stays silent: strict rc 0, fleet reported as pending", (t) => {
  const r = runGate(t, { roles: rolesWithKeyBy("change") }, ["--strict"]);

  assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
  assert.match(r.stdout, /^pack=tide-coding-roles declared="change" effective="change" state=declared$/m);
  assert.match(r.stdout, /^pack=tide-coding-fleet declared=none effective=none state=pending$/m);
  assert.match(r.stdout, /fleet:pending/, "the silent template is still reported, not hidden");
  assert.match(r.stdout, /note: tide-coding-fleet declares no memory\.schema\.key_by/, "and explained as a non-blocker");
  assert.equal(r.stderr.trim(), "", "a silent template is not a failure");
});

test("both packs declare change: strict rc 0 — the shape the pack half will land in", (t) => {
  const r = runGate(t, { roles: rolesWithKeyBy("change"), fleet: fleetWithKeyBy("change") }, ["--strict"]);

  assert.equal(r.status, 0, `agreement must pass the gate\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /^pack=tide-coding-roles declared="change" effective="change" state=declared$/m);
  assert.match(r.stdout, /^pack=tide-coding-fleet declared="change" effective="change" state=declared$/m);
  assert.equal(r.stderr.trim(), "", "agreement is not a warning");
});

test("report on declared roles + silent fleet: rc 0, fleet reports pending as a note", (t) => {
  // The post-4.1 shape in report mode: roles declared, fleet silent. Report
  // exits 0 (no absence, no conflict) and the fleet note goes to stdout because
  // the run is clean — a stderr complaint would claim a failure that did not
  // happen.
  const r = runGate(t, { roles: rolesWithKeyBy("change") }, ["--report"]);

  assert.equal(r.status, 0, `stderr:\n${r.stderr}`);
  assert.match(r.stdout, /^pack=tide-coding-roles declared="change" effective="change" state=declared$/m);
  assert.match(r.stdout, /^pack=tide-coding-fleet declared=none effective=none state=pending$/m);
  assert.match(r.stdout, /note: tide-coding-fleet declares no memory\.schema\.key_by/, "and explained as a non-blocker");
  assert.equal(r.stderr.trim(), "", "a clean report has no stderr");
  assert.equal(GREEN_WORDS.test(r.stdout + r.stderr), false);
});

test("report on a declared pack also exits 0 and says declared (same state, different code path)", (t) => {
  const r = runGate(t, { roles: rolesWithKeyBy("change"), fleet: fleetWithKeyBy("change") }, ["--report"]);

  assert.equal(r.status, 0);
  assert.match(r.stdout, /^pack=tide-coding-roles declared="change" effective="change" state=declared$/m);
  assert.match(r.stdout, /^pack=tide-coding-fleet declared="change" effective="change" state=declared$/m);
  assert.equal(GREEN_WORDS.test(r.stdout + r.stderr), false);
});

// ── conflict and refusal ────────────────────────────────────────────────────

test("roles change + fleet wave: fleet_conflict, rc 1, neither side preferred", (t) => {
  const r = runGate(t, { roles: rolesWithKeyBy("change"), fleet: fleetWithKeyBy("wave") }, ["--strict"]);

  assert.equal(r.status, 1);
  assert.match(r.stderr, /fleet_conflict/, "the code the spec pins");
  assert.match(r.stderr, /"wave"/, "what the template says");
  assert.match(r.stderr, /"change"/, "what the contract requires");
  assert.match(r.stdout, /state=fleet_conflict/);
  // The roles row is untouched by the fleet's mistake: one root's defect must
  // not relabel the other root's fact.
  assert.match(r.stdout, /^pack=tide-coding-roles declared="change" effective="change" state=declared$/m);
});

test("fleet conflict is fatal in report mode too: a disagreement is a defect, not an absence", (t) => {
  const r = runGate(t, { roles: rolesWithKeyBy("change"), fleet: fleetWithKeyBy("wave") }, ["--report"]);

  assert.equal(r.status, 1, "report must not launder a conflict into rc 0");
  assert.match(r.stderr, /fleet_conflict/);
});

test("pending roles + conflicting fleet: both roots are named; report downgrades only the absence", (t) => {
  // Two defects at once. A diagnostic that stops at the first would leave the
  // template disagreement for the next run to discover; and `report` must not
  // launder the conflict through the roles half being merely pending.
  const strict = runGate(t, { fleet: fleetWithKeyBy("wave") }, ["--strict"]);

  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /NOT DECLARED tide-coding-roles/, "strict: the absence is fatal");
  assert.match(strict.stderr, /FLEET CONFLICT \(fleet_conflict\) tide-coding-fleet/);

  const report = runGate(t, { fleet: fleetWithKeyBy("wave") }, ["--report"]);

  assert.equal(report.status, 1, "the conflict keeps report fatal even when the other violation is only an absence");
  assert.match(report.stdout, /note: NOT DECLARED tide-coding-roles/, "report: the absence moves to a note");
  assert.match(report.stderr, /FLEET CONFLICT \(fleet_conflict\) tide-coding-fleet/, "report: the conflict does not move");
  assert.match(report.stdout, /roles:pending/);
  assert.match(report.stdout, /state=fleet_conflict/);
});

test("an unknown key is refused by the shared vocabulary and lists every known key", (t) => {
  const r = runGate(t, { roles: rolesWithKeyBy("sprint") }, ["--strict"]);

  assert.equal(r.status, 1);
  assert.match(r.stderr, /schema_key_by_invalid/);
  assert.match(r.stderr, /"sprint"/, "the literal the author wrote");
  // Both dev keys must appear — the list comes from lib/pack-memory.js, which is
  // what proves this gate did not grow a private copy of the closed vocabulary.
  assert.match(r.stderr, /wave/);
  assert.match(r.stderr, /change/);
  assert.match(r.stdout, /declared="sprint" effective=none state=invalid/);
});

test("a known-but-wrong key (wave) is invalid, not pending, and reports the effective value", (t) => {
  const r = runGate(t, { roles: rolesWithKeyBy("wave") }, ["--strict"]);

  assert.equal(r.status, 1);
  assert.match(r.stderr, /schema_key_by_not_expected/);
  assert.match(r.stdout, /declared="wave" effective="wave" state=invalid/);
});

test("a domain/key disagreement is surfaced as schema_domain_mismatch, never as pending", (t) => {
  // `schema.domain` and `schema.key_by` are two spellings of one decision, and
  // lib/pack-memory.js::checkSchemaAgreement refuses a pair that disagrees
  // (change belongs to dev, not lex). The gate's job is to forward that refusal:
  // a gate that only understood key spelling would have to call this manifest
  // "nothing usable declared" and report a healthy absence instead of a defect.
  const mismatched = { ...ROLES_MAIN, memory: { schema: { domain: "lex", key_by: "change" } } };

  for (const mode of ["--strict", "--report"]) {
    const r = runGate(t, { roles: mismatched }, [mode]);

    assert.equal(r.status, 1, `${mode}: a written-but-refused declaration is a defect in both modes\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stderr, /schema_domain_mismatch/, `${mode}: the platform's own refusal code`);
    assert.match(r.stderr, /REFUSED tide-coding-roles/, `${mode}: the refusing pack is named`);
    assert.match(r.stdout, /^pack=tide-coding-roles declared="change" effective=none state=invalid$/m, `${mode}: the written literal is shown verbatim, and the key is not effective`);
    assert.doesNotMatch(r.stdout, /roles:pending/, `${mode}: a refused declaration must not read as an absence`);
  }
});

test("report downgrades absence only: a refused declaration still exits 1", (t) => {
  const r = runGate(t, { roles: rolesWithKeyBy("sprint") }, ["--report"]);

  assert.equal(r.status, 1, "report mode must not turn a typo into a passing report");
  assert.match(r.stderr, /REFUSED tide-coding-roles/);
  assert.match(r.stdout, /state=invalid/);
});

// ── a malformed block is refused on either root, never read as silence ─────
//
// The module's own test proves the compile refuses these shapes; what lives ONLY
// in this gate is the meaning attached to the verdict — `pending` is the
// documented non-blocker (design D1), so a malformed block that got classified
// `pending` would be waved through as "nothing declared" instead of reported as
// a defect. That mapping is the gate's own logic, so it is pinned here.

test("a malformed roles memory block is REFUSED in both modes, never pending", (t) => {
  // Two shapes a hand-edited manifest actually produces: a YAML list habit and a
  // key typed without quotes. Both compile-refused; neither is "not declared yet".
  for (const manifest of [{ ...ROLES_MAIN, memory: [] }, { ...ROLES_MAIN, memory: { schema: { key_by: 7 } } }]) {
    for (const mode of ["--strict", "--report"]) {
      const r = runGate(t, { roles: manifest }, [mode]);
      const label = `${mode} ${JSON.stringify(manifest.memory)}`;

      assert.equal(r.status, 1, `${label}: a written-but-unusable block is a defect in both modes\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      assert.match(r.stderr, /REFUSED tide-coding-roles: (?:memory_not_object|schema_key_by_invalid)/, label);
      assert.match(r.stdout, /^pack=tide-coding-roles declared=none effective=none state=invalid$/m, label);
      assert.doesNotMatch(r.stdout, /roles:pending/, `${label}: a refused block must not read as an absence`);
      assert.doesNotMatch(r.stdout, /note: NOT DECLARED/, `${label}: the pending note is for silence only`);
    }
  }
});

test("a malformed fleet block is not the silence that D1 excuses", (t) => {
  // `fleet:pending` blocks nothing because "the template declares no schema";
  // a template whose schema does not compile is the opposite fact. If the gate
  // ever collapsed the two, the one root it only polices for agreement would be
  // the root nobody polices at all.
  const brokenFleet = { ...FLEET_MAIN, memory: { ...FLEET_MAIN.memory, schema: "change" } };

  for (const mode of ["--strict", "--report"]) {
    const r = runGate(t, { roles: rolesWithKeyBy("change"), fleet: brokenFleet }, [mode]);

    assert.equal(r.status, 1, `${mode}: a refused template must fail even though roles is declared\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stderr, /REFUSED tide-coding-fleet: memory_axis_invalid/, `${mode}: the refusing axis is named`);
    assert.match(r.stdout, /^pack=tide-coding-fleet declared=none effective=none state=invalid$/m, mode);
    assert.doesNotMatch(r.stdout, /fleet:pending/, `${mode}: a refused block is not silence`);
    assert.doesNotMatch(r.stdout, /note: tide-coding-fleet declares no/, `${mode}: the non-blocker note is for real silence only`);
  }
  assert.equal(GREEN_WORDS.test(runGate(t, { fleet: brokenFleet }, ["--report"]).stdout), false, "and still no green word for it");
});

// ── tool failures are exit 2, never pending ────────────────────────────────

test("a missing roles manifest is a tool failure (rc 2), never pending", (t) => {
  const r = runGate(t, { roles: null }, ["--report"]);

  assert.equal(r.status, 2);
  assert.match(r.stderr, /TOOL FAILURE/);
  assert.match(r.stderr, /tide-coding-roles\/manifest\.json/, "the file is named");
  assert.doesNotMatch(r.stdout, /state=pending/, "a deleted manifest must not read as an absence");
  assert.doesNotMatch(r.stdout, /roles:pending/);
  assert.doesNotMatch(r.stdout, /verdict:/, "no verdict is issued from an unread checkout");
});

test("invalid JSON is a tool failure (rc 2) naming the parse error", (t) => {
  const r = runGate(t, { rolesText: '{ "memory": { "schema": ' }, ["--report"]);

  assert.equal(r.status, 2);
  assert.match(r.stderr, /TOOL FAILURE/);
  assert.match(r.stderr, /not valid JSON/);
  assert.match(r.stderr, /tide-coding-roles\/manifest\.json/);
  assert.doesNotMatch(r.stdout, /pending/);
});

test("JSON that is not an object is a tool failure, not an empty declaration", (t) => {
  for (const body of ["[]", "null", '"roles"']) {
    const r = runGate(t, { rolesText: body }, ["--report"]);
    assert.equal(r.status, 2, `body ${body}`);
    assert.match(r.stderr, /not an object|not valid JSON/, `body ${body}`);
    assert.doesNotMatch(r.stdout, /state=pending/, `body ${body}`);
  }
});

test("a missing fleet manifest is a tool failure: the consistency half cannot run", (t) => {
  const r = runGate(t, { fleet: null }, ["--report"]);

  assert.equal(r.status, 2);
  assert.match(r.stderr, /tide-coding-fleet\/manifest\.json/);
  assert.doesNotMatch(r.stdout, /verdict:/);
});

test("invalid JSON in the fleet manifest is the same tool failure, rc 2", (t) => {
  // The second read must fail the same way as the first: a half-read pair is
  // not a verdict, whichever half broke.
  const r = runGate(t, { fleetText: '{ "memory": { "schema": ' }, ["--report"]);

  assert.equal(r.status, 2);
  assert.match(r.stderr, /TOOL FAILURE/);
  assert.match(r.stderr, /tide-coding-fleet\/manifest\.json/);
  assert.match(r.stderr, /not valid JSON/);
  assert.doesNotMatch(r.stdout, /verdict:/);
});

// ── the mode is chosen, never guessed ───────────────────────────────────────

test("no mode, both modes, or an unknown flag: rc 2 with usage", (t) => {
  for (const args of [[], ["--strict", "--report"], ["--stirct"], ["--json"]]) {
    const r = runGate(t, {}, args);
    assert.equal(r.status, 2, `args ${JSON.stringify(args)}`);
    assert.match(r.stderr, /usage:/, `args ${JSON.stringify(args)}`);
  }
});

// ── no run announces green, on any shape ───────────────────────────────────

test("no report-mode run prints green/ok/pass, whatever the shape", (t) => {
  const shapes = [
    { label: "main", fixture: {} },
    { label: "declared", fixture: { roles: rolesWithKeyBy("change"), fleet: fleetWithKeyBy("change") } },
    { label: "fleet-pending", fixture: { roles: rolesWithKeyBy("change") } },
    { label: "conflict", fixture: { roles: rolesWithKeyBy("change"), fleet: fleetWithKeyBy("wave") } },
    { label: "invalid", fixture: { roles: rolesWithKeyBy("sprint") } },
  ];
  for (const { label, fixture } of shapes) {
    const r = runGate(t, fixture, ["--report"]);
    assert.equal(GREEN_WORDS.test(r.stdout + r.stderr), false, `shape ${label} printed a green word:\n${r.stdout}${r.stderr}`);
  }
});

test("strict mode never dresses a result as green/ok/pass either", (t) => {
  // Exit 0 IS the pass signal in strict mode; a printed "green" would be a
  // second, drifting source of truth for the same fact.
  const shapes = [
    { label: "main", fixture: {} },
    { label: "declared", fixture: { roles: rolesWithKeyBy("change"), fleet: fleetWithKeyBy("change") } },
    { label: "fleet-pending", fixture: { roles: rolesWithKeyBy("change") } },
    { label: "conflict", fixture: { roles: rolesWithKeyBy("change"), fleet: fleetWithKeyBy("wave") } },
    { label: "invalid", fixture: { roles: rolesWithKeyBy("sprint") } },
  ];
  for (const { label, fixture } of shapes) {
    const r = runGate(t, fixture, ["--strict"]);
    assert.equal(GREEN_WORDS.test(r.stdout + r.stderr), false, `shape ${label} printed a green word:\n${r.stdout}${r.stderr}`);
  }
});

// ── the pure classifier, without a process ─────────────────────────────────

test("classifyTideMemoryPacks: absence is report-only-0 and never `ok`", () => {
  const strict = classifyTideMemoryPacks({ roles: ROLES_MAIN, fleet: FLEET_MAIN, mode: "strict" });
  assert.equal(strict.roles.state, "pending");
  assert.equal(strict.roles.ok, false, "pending is not ok");
  assert.equal(strict.roles.keyBy, null);
  assert.equal(strict.fleet.state, "pending");
  assert.equal(strict.exitCode, 1);
  assert.equal(strict.reason, "tide-coding-roles:pending");

  const report = classifyTideMemoryPacks({ roles: ROLES_MAIN, fleet: FLEET_MAIN, mode: "report" });
  assert.equal(report.exitCode, 0, "the same state, a different exit code: that is the whole difference");
  assert.equal(report.roles.state, "pending");
});

test("classifyTideMemoryPacks: pending roles with a conflicting fleet is still a defect", () => {
  // `every(violating => pending)` is the rule; one non-pending violation must
  // keep report at 1 even though the roles half alone would have been fine.
  const r = classifyTideMemoryPacks({ roles: ROLES_MAIN, fleet: fleetWithKeyBy("wave"), mode: "report" });
  assert.equal(r.roles.state, "pending");
  assert.equal(r.fleet.state, "fleet_conflict");
  assert.equal(r.exitCode, 1);
  assert.equal(r.reason, "tide-coding-roles:pending,tide-coding-fleet:fleet_conflict");
});

test("classifyTideMemoryPacks: declared roles + silent fleet is 0 in both modes", () => {
  for (const mode of ["strict", "report"]) {
    const r = classifyTideMemoryPacks({ roles: rolesWithKeyBy("change"), fleet: FLEET_MAIN, mode });
    assert.equal(r.roles.state, "declared", mode);
    assert.equal(r.fleet.state, "pending", mode);
    assert.equal(r.exitCode, 0, mode);
    assert.equal(r.reason, null, "a silent template is not a violation");
  }
});

test("classifyTideMemoryPacks: a fleet key outside the vocabulary is invalid, not a conflict", () => {
  // Conflict means "the template picked the other known subject"; an unknown
  // literal is the vocabulary's refusal, and the code must say so.
  const r = classifyTideMemoryPacks({ roles: rolesWithKeyBy("change"), fleet: fleetWithKeyBy("sprint"), mode: "strict" });
  assert.equal(r.fleet.state, "invalid");
  assert.equal(r.fleet.errors[0].code, "schema_key_by_invalid");
  assert.equal(r.exitCode, 1);
});

test("classifyTideMemoryPacks: a mode it does not know is refused at the boundary", () => {
  for (const mode of ["lenient", "", "STRICT", null]) {
    assert.throws(() => classifyTideMemoryPacks({ roles: ROLES_MAIN, fleet: FLEET_MAIN, mode }), TypeError, `mode ${JSON.stringify(mode)}`);
  }
  // Omitting the mode means strict — the safe default, and the one the CLI's
  // "exactly one mode required" rule exists to make explicit.
  assert.equal(classifyTideMemoryPacks({ roles: rolesWithKeyBy("change"), fleet: FLEET_MAIN }).mode, "strict");
});

// ── default root + structure ───────────────────────────────────────────────

test("without FLEET_PACKS_ROOT the gate reads ../fleet-packs and agrees with the pure classifier", (t) => {
  // The default root is the sibling checkout — the only place the declaration
  // will ever actually land (task 4.1). TWO worlds must stay green: today's
  // silence (`pending`) and the post-4.1 `declared`. So this test pins neither
  // world; it pins AGREEMENT. The CLI, reading the real files, must classify
  // exactly what the pure classifier says about those same two objects.
  //
  // That is the assertion "not rc 2" could not make: a gate that read the real
  // manifest two levels too shallow (or read a `memory` block that is a string)
  // and reported `pending` for a declared pack would still exit 0 with no green
  // word — and this is the ONLY test that touches a manifest nobody on this file
  // wrote.
  const defaultRoot = path.resolve(REPO, "..", "fleet-packs");
  const rolesFile = path.join(defaultRoot, "tide", "tide-coding-roles", "manifest.json");
  const fleetFile = path.join(defaultRoot, "tide", "tide-coding-fleet", "manifest.json");
  if (!existsSync(rolesFile)) {
    t.skip(`no sibling checkout at ${defaultRoot}`);
    return;
  }

  const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
  const expected = classifyTideMemoryPacks({ roles: readJson(rolesFile), fleet: readJson(fleetFile), mode: "report" });

  const env = { ...process.env };
  delete env.FLEET_PACKS_ROOT;
  const r = spawnSync(process.execPath, [GATE, "--report"], { encoding: "utf8", env });
  const out = r.stdout ?? "";

  assert.notEqual(r.status, 2, `the default root must resolve to the sibling checkout\n${r.stderr}`);
  assert.ok(out.includes(`fleet-packs root: ${defaultRoot}`), "the resolved root is printed, so the reader knows what was read");

  for (const row of [expected.roles, expected.fleet]) {
    assert.match(out, new RegExp(`^pack=${row.pack} declared=\\S+ effective=\\S+ state=${row.state}$`, "m"), `${row.pack} on the real checkout`);
    if (row.state === "declared") {
      // A declared pack whose key is not effective is the exact defect the
      // three states exist to keep visible; the state alone would hide it.
      assert.doesNotMatch(out, new RegExp(`^pack=${row.pack} .*effective=none`, "m"), `${row.pack} is declared, so its key must be effective`);
    }
  }
  assert.match(out, new RegExp(`^verdict: roles:${expected.roles.state} fleet:${expected.fleet.state} mode=report$`, "m"), "the verdict names the same two states");
  assert.equal(r.status, expected.exitCode, "and the exit code is the classifier's, not a guessed severity");
  assert.equal(GREEN_WORDS.test(out + (r.stderr ?? "")), false);
});

test("the gate classifies through the shared module and owns no second vocabulary", () => {
  const src = readFileSync(GATE, "utf8");
  assert.match(src, /from "\.\.\/lib\/tide-memory-domain\.js"/, "the tri-state comes from the pure module, not from this file");
  assert.match(src, /tideMemoryPolicyState/, "one classifier for both packs");
  assert.equal(
    /instrument|party|case_no|supplier|sku/.test(src),
    false,
    "the closed key set lives in lib/pack-memory.js; a copy here would drift from what the store indexes",
  );
});
